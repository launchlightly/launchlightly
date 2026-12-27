// Contract test: LaunchDarkly's official Node.js server SDK against a running Flagwire.
// Usage: FLAGWIRE_URL=http://127.0.0.1:8787 FLAGWIRE_SDK_KEY=sdk-spike-0000 node tests/contract/node/run.mjs
import { init } from '@launchdarkly/node-server-sdk';

const BASE = process.env.FLAGWIRE_URL ?? 'http://127.0.0.1:8787';
const KEY = process.env.FLAGWIRE_SDK_KEY ?? 'sdk-spike-0000';
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
};
const post = (path) => fetch(`${BASE}${path}`, { method: 'POST' }).then((r) => r.json());
const b64url = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');

await post('/debug/reset');

const client = init(KEY, {
  baseUri: BASE,
  streamUri: BASE,
  eventsUri: BASE,
  logger: { error: console.error, warn: () => {}, info: () => {}, debug: () => {} },
});

try {
  await client.waitForInitialization({ timeout: 10 });
  check('SDK initializes over the /all stream', client.initialized());

  const plain = { kind: 'user', key: 'user-42' };
  const example = { kind: 'user', key: 'user-43', email: 'sam@example.com' };
  check('off flag serves off variation', (await client.variation('spike-flag', plain, 'default')) === false);

  // Toggle on and time how long the SDK takes to see it.
  const seen = new Promise((resolve) => client.once('update:spike-flag', () => resolve(Date.now())));
  const t0 = Date.now();
  await post('/debug/toggle?flag=spike-flag');
  const t1 = await Promise.race([seen, new Promise((r) => setTimeout(() => r(null), 5000))]);
  check('live change reaches the SDK', t1 !== null, t1 ? `${t1 - t0} ms after the toggle` : 'no update in 5 s');
  check('fallthrough serves true once on', (await client.variation('spike-flag', plain, 'default')) === true);
  check('rule match reason', (await client.variationDetail('spike-flag', example, 'default')).reason.kind === 'RULE_MATCH');

  // Parity: the SDK's own local evaluation vs the server's /sdk/evalx endpoint, for 300 contexts.
  let mismatches = 0;
  for (let i = 0; i < 300; i++) {
    const ctx = { kind: 'user', key: `user-${i}`, country: i % 3 === 0 ? 'IN' : 'US', email: i % 5 === 0 ? `u${i}@example.com` : `u${i}@test.dev` };
    const local = (await client.allFlagsState(ctx)).allValues();
    const res = await fetch(`${BASE}/sdk/evalx/contexts/${b64url(ctx)}`, { headers: { Authorization: KEY } });
    const remote = await res.json();
    for (const [k, v] of Object.entries(local)) {
      if (JSON.stringify(remote[k]?.value) !== JSON.stringify(v)) mismatches++;
    }
  }
  check('server evaluation matches SDK evaluation (300 contexts x 4 flags)', mismatches === 0, `${mismatches} mismatches`);

  // Events: the SDK flushes analytics to /bulk; the server must accept them.
  let eventError = null;
  await client.flush((err) => { eventError = err ?? null; });
  check('event flush accepted', eventError === null, eventError ? String(eventError) : '');
} catch (err) {
  check('unexpected error', false, String(err));
} finally {
  client.close();
}

const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
