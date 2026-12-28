// Contract test: LaunchDarkly's official Node.js server SDK against a running LaunchLightly.
// Run `npm run test:setup` first; it writes tests/contract/.state.json.
import { readFileSync } from 'node:fs';
import { init } from '@launchdarkly/node-server-sdk';

const S = JSON.parse(readFileSync(new URL('../.state.json', import.meta.url), 'utf8'));
const results = [];
const check = (name, ok, detail = '') => {
  results.push(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
};
const toggle = (flag, on) => fetch(`${S.base}/api/v2/flags/${S.project}/${flag}/environments/${S.env}/toggle`, {
  method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: S.cookie }, body: JSON.stringify({ on }),
}).then((r) => { if (!r.ok) throw new Error(`toggle failed: ${r.status}`); });
const b64url = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');
const quiet = { error: console.error, warn: () => {}, info: () => {}, debug: () => {} };

// Start from a known state, so this test can run after any other.
await toggle('spike-flag', false);
const client = init(S.sdkKey, { baseUri: S.base, streamUri: S.base, eventsUri: S.base, logger: quiet });
try {
  await client.waitForInitialization({ timeout: 10 });
  check('SDK initializes over the /all stream', client.initialized());

  const plain = { kind: 'user', key: 'user-42' };
  const example = { kind: 'user', key: 'user-43', email: 'sam@example.com' };
  check('off flag serves off variation', (await client.variation('spike-flag', plain, 'default')) === false);

  const seen = new Promise((resolve) => client.once('update:spike-flag', () => resolve(Date.now())));
  const t0 = Date.now();
  await toggle('spike-flag', true);
  const t1 = await Promise.race([seen, new Promise((r) => setTimeout(() => r(null), 5000))]);
  check('dashboard change reaches the SDK live', t1 !== null, t1 ? `${t1 - t0} ms after the API call` : 'no update in 5 s');
  check('fallthrough serves true once on', (await client.variation('spike-flag', plain, 'default')) === true);
  check('rule match reason', (await client.variationDetail('spike-flag', example, 'default')).reason.kind === 'RULE_MATCH');
  check('individual target', (await client.variation('checkout-theme', { kind: 'user', key: 'user-0' }, 'x')) === 'modern');
  check('organization target', (await client.variation('checkout-theme', { kind: 'organization', key: 'org-9' }, 'x')) === 'modern');
  check('segment match', (await client.variation('max-uploads', { kind: 'user', key: 'user-1' }, 0)) === 50);
  check('segment exclusion', (await client.variation('max-uploads', { kind: 'user', key: 'user-3', country: 'IN' }, 0)) === 5);

  // Parity: SDK local evaluation vs the server's /sdk/evalx endpoint, for 300 contexts.
  let mismatches = 0;
  for (let i = 0; i < 300; i++) {
    const ctx = { kind: 'user', key: `user-${i}`, country: i % 3 === 0 ? 'IN' : 'US', email: i % 5 === 0 ? `u${i}@example.com` : `u${i}@test.dev` };
    const local = (await client.allFlagsState(ctx)).allValues();
    const remote = await (await fetch(`${S.base}/sdk/evalx/contexts/${b64url(ctx)}`, { headers: { Authorization: S.sdkKey } })).json();
    for (const [k, v] of Object.entries(local)) if (JSON.stringify(remote[k]?.value) !== JSON.stringify(v)) mismatches++;
  }
  check('server evaluation matches SDK evaluation (300 contexts x 4 flags)', mismatches === 0, `${mismatches} mismatches`);

  // Polling mode: a second client that polls /sdk/latest-all instead of streaming.
  const poller = init(S.sdkKey, { baseUri: S.base, streamUri: S.base, eventsUri: S.base, stream: false, logger: quiet });
  await poller.waitForInitialization({ timeout: 10 });
  check('polling mode initializes', poller.initialized());
  check('polling mode evaluates', (await poller.variation('spike-flag', plain, 'default')) === true);
  poller.close();

  const bad = init('sdk-not-a-real-key', { baseUri: S.base, streamUri: S.base, eventsUri: S.base, logger: { ...quiet, error: () => {} } });
  const badOk = await bad.waitForInitialization({ timeout: 3 }).then(() => true, () => false);
  check('wrong SDK key is refused', !badOk);
  bad.close();

  let eventError = null;
  await client.flush((err) => { eventError = err ?? null; });
  check('event flush accepted', eventError === null, eventError ? String(eventError) : '');
} catch (err) {
  check('unexpected error', false, String(err?.stack ?? err));
} finally {
  client.close();
}

const failed = results.filter((ok) => !ok).length;
console.log(`\nNode.js: ${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
