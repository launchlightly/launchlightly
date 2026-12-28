// Contract test for the platform features: REST API tokens, semantic patch and JSON Patch,
// roles, scheduled changes, insights from real SDK events, live events and the importer.
// Needs EVENTS_MODE=full on the server. Run `npm run test:setup` first.
import { readFileSync } from 'node:fs';
import { init } from '@launchdarkly/node-server-sdk';
import { startFixture } from './ld-fixture.mjs';

const S = JSON.parse(readFileSync(new URL('../.state.json', import.meta.url), 'utf8'));
const results = [];
const check = (name, ok, detail = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const call = async (path, { method = 'GET', body, auth, cookie = S.cookie, type = 'application/json' } = {}) => {
  const headers = { 'Content-Type': type, ...(auth ? { Authorization: auth } : { Cookie: cookie }) };
  const res = await fetch(`${S.base}/api/v2${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  return { status: res.status, data: text ? JSON.parse(text) : null };
};
const quiet = { error: () => {}, warn: () => {}, info: () => {}, debug: () => {} };
const P = S.project, E = S.env;

// ---- tokens and REST API ----
const writer = await call('/tokens', { method: 'POST', body: { name: 'contract writer', role: 'writer' } });
const reader = await call('/tokens', { method: 'POST', body: { name: 'contract reader', role: 'reader' } });
check('API tokens are created', writer.status === 201 && writer.data.token.startsWith('api-'));
const W = writer.data.token, R = reader.data.token;
check('token reads the REST API', (await call(`/flags/${P}`, { auth: W })).data.items.length === 4);
check('reader token cannot write', (await call(`/flags/${P}/spike-flag/environments/${E}/toggle`, { method: 'POST', body: { on: true }, auth: R })).status === 403);
check('bad token is refused', (await call(`/flags/${P}`, { auth: 'api-nope' })).status === 401);

const client = init(S.sdkKey, { baseUri: S.base, streamUri: S.base, eventsUri: S.base, logger: quiet, flushInterval: 1 });
await client.waitForInitialization({ timeout: 10 });

const sem = (instructions, extra = {}) => call(`/flags/${P}/spike-flag`, { method: 'PATCH', auth: W, type: 'application/json; domain-model=launchdarkly.semanticpatch', body: { environmentKey: E, instructions, ...extra } });
let r = await sem([{ kind: 'turnFlagOn' }, { kind: 'addTargets', contextKind: 'user', values: ['t-1', 't-2'], variation: 1 }, { kind: 'updateFallthroughVariationOrRollout', variation: 0 }], { comment: 'semantic test' });
check('semantic patch applies', r.status === 200 && r.data.environments[E].on === true, JSON.stringify(r.data?.message ?? ''));
await sleep(300);
check('semantic patch reaches the SDK', (await client.variation('spike-flag', { kind: 'user', key: 't-1' }, null)) === false
  && (await client.variation('spike-flag', { kind: 'user', key: 'other' }, null)) === true);
r = await sem([{ kind: 'removeTargets', contextKind: 'user', values: ['t-1'], variation: 1 }, { kind: 'addRule', clauses: [{ attribute: 'plan', op: 'in', values: ['free'] }], variation: 1, ruleId: 'free-plan' }]);
check('semantic patch adds a rule', r.data.environments[E].rules.some((x) => x.id === 'free-plan'));
const ids = (await call(`/flags/${P}/spike-flag`, { auth: W })).data.variations.map((v) => v._id);
r = await sem([{ kind: 'updateOffVariation', variationId: ids[1] }, { kind: 'updateRuleVariationOrRollout', ruleId: 'free-plan', rolloutWeights: { [ids[0]]: 40000, [ids[1]]: 60000 } }]);
check('semantic patch accepts variation ids', r.status === 200 && r.data.environments[E].offVariation === 1
  && r.data.environments[E].rules.find((x) => x.id === 'free-plan').rollout.variations[1].weight === 60000, JSON.stringify(r.data?.message ?? ''));
check('another flag\'s variation id is refused', (await sem([{ kind: 'updateOffVariation', variationId: 'nope-v0' }])).status === 400);
r = await sem([{ kind: 'updateRuleVariationOrRollout', ruleId: 'free-plan', variationId: ids[1] }, { kind: 'updateOffVariation', variationId: ids[1] }]);
check('unknown instruction is refused', (await sem([{ kind: 'doSomethingElse' }])).status === 400);

r = await call(`/flags/${P}/checkout-theme`, { method: 'PATCH', auth: W, body: { comment: 'json patch test', patch: [
  { op: 'replace', path: '/description', value: 'Patched with JSON Patch' },
  { op: 'replace', path: `/environments/${E}/fallthrough`, value: { variation: 0 } },
] } });
check('JSON Patch applies to settings and targeting', r.status === 200 && r.data.description === 'Patched with JSON Patch' && r.data.environments[E].fallthrough.variation === 0, JSON.stringify(r.data?.message ?? ''));
await sleep(300);
check('JSON Patch reaches the SDK', (await client.variation('checkout-theme', { kind: 'user', key: 'user-77' }, null)) === 'classic');
check('JSON Patch test op guards changes', (await call(`/flags/${P}/checkout-theme`, { method: 'PATCH', auth: W, body: [{ op: 'test', path: '/description', value: 'nope' }] })).status === 400);
const audit = await call(`/auditlog?project=${P}&key=checkout-theme`, { auth: R });
check('audit log names the token', audit.data.items.some((a) => a.actor.name.includes('API token') && a.comment === 'json patch test'));

// ---- members and roles ----
const member = await call('/members', { method: 'POST', body: { email: `reader-${P}@launchlightly.test`, role: 'reader' } });
check('member is added with a one-time password', member.status === 201 && member.data.temporaryPassword.length >= 10);
const login = await fetch(`${S.base}/api/v2/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: member.data.email, password: member.data.temporaryPassword }) });
const readerCookie = (login.headers.get('set-cookie') ?? '').split(';')[0];
check('new member can sign in', login.status === 200);
check('reader member cannot change flags', (await call(`/flags/${P}/spike-flag/environments/${E}/toggle`, { method: 'POST', body: { on: false }, cookie: readerCookie })).status === 403);

// ---- scheduled change ----
r = await call(`/flags/${P}/spike-flag/environments/${E}/scheduled`, { method: 'POST', auth: W, body: { executionDate: Date.now() + 3000, instructions: [{ kind: 'turnFlagOff' }], comment: 'scheduled test' } });
check('change is scheduled', r.status === 201);
const off = new Promise((resolve) => client.once('update:spike-flag', resolve));
const fired = await Promise.race([off.then(() => true), sleep(15000).then(() => false)]);
const sched = await call(`/flags/${P}/spike-flag/environments/${E}/scheduled`, { auth: R });
check('scheduled change runs on time and reaches the SDK', fired && sched.data.items[0].status === 'done', sched.data.items[0]?.status);

// ---- insights from real SDK events ----
await call(`/live-events/${P}/${E}`, { auth: R }); // opens the live view
await sleep(11000); // the server checks whether the live view is open at most every 10 s
for (let i = 0; i < 20; i++) await client.variation('max-uploads', { kind: 'user', key: `ins-${i}`, name: `Insight ${i}` }, 0);
client.track('checkout-completed', { kind: 'user', key: 'ins-1' }, null, 42);
await client.flush();
await sleep(2000);
const stats = (await call(`/insights/${P}/${E}/flags`, { auth: R })).data.items;
check('evaluation counts come from summary events', (stats['max-uploads']?.total ?? 0) >= 20, JSON.stringify(stats['max-uploads']));
const custom = (await call(`/insights/${P}/${E}/events`, { auth: R })).data.items;
check('custom events are counted', custom.some((x) => x.key === 'checkout-completed' && x.sum >= 42));
const ctxs = (await call(`/contexts/${P}/${E}?q=Insight`, { auth: R })).data.items;
check('contexts are recorded', ctxs.length >= 5);
const ctxFlags = (await call(`/contexts/${P}/${E}/user/ins-1/flags`, { auth: R })).data;
check('a recorded context shows its flag values', ctxFlags.flags['max-uploads'] !== undefined);
const sdks = (await call(`/sdks/${P}/${E}`, { auth: R })).data.items;
check('connected SDKs come from diagnostic events', sdks.some((s) => /node/i.test(s.sdk)), sdks.map((s) => s.sdk).join(','));
const live = (await call(`/live-events/${P}/${E}?since=0`, { auth: R })).data;
check('live events show SDK events', live.items.length > 0, `mode ${live.eventsMode}`);
client.close();

// ---- segments that use segments ----
const seg = (key, values) => call(`/segments/${P}/${E}/${key}`, { method: 'PUT', body: { name: key, rules: values ? [{ id: `${key}-r`, clauses: [{ attribute: 'segmentMatch', op: 'segmentMatch', values }] }] : [] } });
await call(`/segments/${P}/${E}`, { method: 'POST', body: { key: 'inner', name: 'inner' } });
await call(`/segments/${P}/${E}`, { method: 'POST', body: { key: 'outer', name: 'outer' } });
check('a segment can use another segment', (await seg('outer', ['inner'])).status === 200);
check('segments cannot form a loop', (await seg('inner', ['outer'])).status === 400);
check('a used segment cannot be deleted', (await call(`/segments/${P}/${E}/inner`, { method: 'DELETE' })).status === 400);

// ---- importer ----
const fixture = await startFixture(8799);
r = await call('/import/launchdarkly', { method: 'POST', body: { accessToken: 'api-ld-fixture-token', projectKey: 'shop', newProjectKey: `shop-${P}`, apiHost: 'http://127.0.0.1:8799', sdkHost: 'http://127.0.0.1:8799', sdkKeys: { production: 'sdk-ld-fixture-production' } } });
check('import reads the project', r.status === 201 && r.data.flags === 3 && r.data.segments === 3, JSON.stringify(r.data?.message ?? r.data?.warnings));
check('import reports big segments created empty', (r.data.warnings ?? []).some((w) => w.includes('big')));
check('bad LaunchDarkly token is reported', (await call('/import/launchdarkly', { method: 'POST', body: { accessToken: 'wrong', projectKey: 'shop', newProjectKey: `shop2-${P}`, apiHost: 'http://127.0.0.1:8799' } })).status === 400);
fixture.close();
if (r.status === 201) {
  const imported = init(r.data.sdkKeys.production, { baseUri: S.base, streamUri: S.base, eventsUri: S.base, logger: quiet, sendEvents: false });
  await imported.waitForInitialization({ timeout: 10 });
  check('imported targets work', (await imported.variation('new-checkout', { kind: 'user', key: 'vip-1' }, null)) === true);
  check('imported rules work', (await imported.variation('new-checkout', { kind: 'user', key: 'x', country: 'NL' }, null)) === false);
  check('imported segments and prerequisites work', (await imported.variation('price-tier', { kind: 'user', key: 'vip-1' }, null)) === 'basic'
    && (await imported.variation('price-tier', { kind: 'user', key: 'vip-2' }, null)) === 'max'); // insiders -> beta
  const sdk = await (await fetch(`${S.base}/sdk/latest-all`, { headers: { Authorization: r.data.sdkKeys.production } })).json();
  check('import keeps each environment\'s flag salt', sdk.flags['new-checkout'].salt === 'new-checkout-production'
    && (await (await fetch(`${S.base}/sdk/latest-all`, { headers: { Authorization: r.data.sdkKeys.staging } })).json()).flags['new-checkout'].salt === 'new-checkout-staging');
  check('import keeps segment salts', sdk.segments.beta.salt === 'beta-salt' && sdk.segments.insiders.salt === 'insiders-salt');
  check('import keeps segments that use segments', sdk.segments.insiders.rules[0].clauses[0].op === 'segmentMatch');
  await call(`/flags/shop-${P}/new-checkout/environments/production/toggle`, { method: 'POST', body: { on: true, comment: 'edit after import' } });
  check('an edit keeps the imported salt', (await (await fetch(`${S.base}/sdk/latest-all`, { headers: { Authorization: r.data.sdkKeys.production } })).json()).flags['new-checkout'].salt === 'new-checkout-production');
  check('import keeps migration settings', sdk.flags['db-move'].migration?.checkRatio === 4);
  imported.close();
}

const failed = results.filter((ok) => !ok).length;
console.log(`\nPlatform: ${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
