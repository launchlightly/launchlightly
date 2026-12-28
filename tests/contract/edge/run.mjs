// Contract test for the edge payload: LaunchDarkly's Cloudflare server SDK reads flags from
// Workers KV under `LD-Env-{client-side ID}`. LaunchLightly mirrors every change there, so a Worker
// that binds the same KV namespace can evaluate flags with no network call.
// Run `npm run test:setup` first, with `npm run dev` running.
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { init } from '@launchdarkly/cloudflare-server-sdk';

const S = JSON.parse(readFileSync(new URL('../.state.json', import.meta.url), 'utf8'));
const results = [];
const check = (name, ok, detail = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`); };
const toggle = (flag, on) => fetch(`${S.base}/api/v2/flags/${S.project}/${flag}/environments/${S.env}/toggle`, {
  method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: S.cookie }, body: JSON.stringify({ on }),
});

// Reads the local KV value that `wrangler dev` keeps, the same value a deployed Worker would see.
const rootKey = `LD-Env-${S.clientSideId}`;
const readKv = () => {
  const out = execFileSync('npx', ['wrangler', 'kv', 'key', 'get', '--local', '--binding', 'FLAGS_KV', rootKey],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  return out.slice(out.indexOf('{'));
};
// Stand-in for a KV binding: the SDK only calls get(key, 'text' | 'json').
const kvFrom = (text) => ({ get: async (key, type) => (key === rootKey ? (type === 'json' ? JSON.parse(text) : text) : null) });

const user = { kind: 'user', key: 'edge-user', email: 'someone@example.com' };
const anon = { kind: 'user', key: 'edge-anon' };

await toggle('spike-flag', true);
await new Promise((r) => setTimeout(r, 300));
let text = readKv();
check('KV holds the payload under the SDK key name', text.startsWith('{') && JSON.parse(text).flags?.['spike-flag']);

let client = init(S.clientSideId, kvFrom(text), { sendEvents: false });
await client.waitForInitialization();
check('edge SDK initializes from KV', client.initialized());
const live = await (await fetch(`${S.base}/sdk/latest-all`, { headers: { Authorization: S.sdkKey } })).json();
const expected = live.flags['spike-flag'];
const d = await client.variationDetail('spike-flag', user, 'fallback');
check('edge SDK evaluates a targeting rule', d.value === expected.variations[expected.rules[0].variation], JSON.stringify(d.reason));
const all = await client.allFlagsState(anon);
check('edge SDK sees every flag', Object.keys(all.allValues()).length === Object.keys(live.flags).length, `${Object.keys(all.allValues()).length} flags`);
await client.close();

await toggle('spike-flag', false);
await new Promise((r) => setTimeout(r, 300));
text = readKv();
check('a dashboard change reaches KV', JSON.parse(text).flags['spike-flag'].on === false);
client = init(S.clientSideId, kvFrom(text), { sendEvents: false });
await client.waitForInitialization();
const off = await client.variation('spike-flag', user, 'fallback');
check('edge SDK serves the off variation after the change', off === expected.variations[expected.offVariation], String(off));
await client.close();
await toggle('spike-flag', true);

const passed = results.filter(Boolean).length;
console.log(`\n${passed}/${results.length} passed`);
process.exit(passed === results.length ? 0 : 1);
