// Contract test for Flag Delivery v2 (FDv2): LaunchDarkly's Node.js server SDK with its newer
// data system switched on, plus the client-side FDv2 endpoints at the protocol level.
// Run `npm run test:setup` first.
import { readFileSync } from 'node:fs';
import { init } from '@launchdarkly/node-server-sdk';

const S = JSON.parse(readFileSync(new URL('../.state.json', import.meta.url), 'utf8'));
const results = [];
const check = (name, ok, detail = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const toggle = (flag, on) => fetch(`${S.base}/api/v2/flags/${S.project}/${flag}/environments/${S.env}/toggle`, {
  method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: S.cookie }, body: JSON.stringify({ on }),
});
const b64url = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const warnings = [];
const logger = { error: (m) => warnings.push(String(m)), warn: (m) => warnings.push(String(m)), info: () => {}, debug: () => {} };

await toggle('spike-flag', false);

// ---- protocol level ----
const poll = await (await fetch(`${S.base}/sdk/poll`, { headers: { Authorization: S.sdkKey } })).json();
const kinds = poll.events.map((e) => e.event);
check('poll returns a full transfer', kinds[0] === 'server-intent' && kinds.at(-1) === 'payload-transferred' && poll.events[0].data.payloads[0].intentCode === 'xfer-full');
check('poll carries flags and segments', poll.events.some((e) => e.data.kind === 'flag' && e.data.key === 'spike-flag') && poll.events.some((e) => e.data.kind === 'segment'));
const state = poll.events.at(-1).data.state;
const again = await (await fetch(`${S.base}/sdk/poll?basis=${encodeURIComponent(state)}`, { headers: { Authorization: S.sdkKey } })).json();
check('poll with a current basis says nothing changed', again.events.length === 1 && again.events[0].data.payloads[0].intentCode === 'none');

// ---- Node.js server SDK with FDv2 ----
const client = init(S.sdkKey, { baseUri: S.base, streamUri: S.base, eventsUri: S.base, sendEvents: false, logger, dataSystem: {} });
try {
  await client.waitForInitialization({ timeout: 10 });
  check('SDK initializes over FDv2', client.initialized());
  check('FDv2 data evaluates', (await client.variation('spike-flag', { kind: 'user', key: 'u-1' }, null)) === false
    && (await client.variation('max-uploads', { kind: 'user', key: 'user-1' }, null)) === 50);
  const changed = new Promise((resolve) => client.once('update:spike-flag', () => resolve(Date.now())));
  const t0 = Date.now();
  await toggle('spike-flag', true);
  const t1 = await Promise.race([changed, sleep(8000).then(() => null)]);
  check('live change reaches the SDK over the FDv2 stream', t1 !== null, t1 ? `${t1 - t0} ms` : 'no update in 8 s');
  check('value after the change', (await client.variation('spike-flag', { kind: 'user', key: 'u-1' }, null)) === true);
  check('SDK did not fall back to FDv1', !warnings.some((w) => /fdv1|fallback/i.test(w)), warnings.slice(0, 3).join(' | '));
} catch (e) {
  check('FDv2 SDK', false, String(e));
} finally {
  client.close();
}

// ---- client-side FDv2 ----
const ctx = { kind: 'user', key: 'user-1' };
const cpoll = await (await fetch(`${S.base}/sdk/poll/eval/${b64url(ctx)}`, { headers: { Authorization: S.clientSideId } })).json();
const evals = Object.fromEntries(cpoll.events.filter((e) => e.event === 'put-object').map((e) => [e.data.key, e.data]));
check('client FDv2 poll returns flag-eval objects', evals['spike-flag']?.kind === 'flag-eval' && evals['spike-flag'].object.value === true);
check('client FDv2 hides mobile-only flags', !evals['max-uploads']);
const mpoll = await (await fetch(`${S.base}/sdk/poll/eval`, { method: 'POST', headers: { Authorization: S.mobileKey, 'Content-Type': 'application/json' }, body: JSON.stringify(ctx) })).json();
check('mobile FDv2 POST poll evaluates the posted context', mpoll.events.some((e) => e.data?.key === 'max-uploads' && e.data.object.value === 50));

const failed = results.filter((ok) => !ok).length;
console.log(`\nFDv2: ${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
