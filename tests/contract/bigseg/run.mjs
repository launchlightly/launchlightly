// Contract test for big segments: members uploaded from a CSV or changed through the
// API, evaluated by the official Node.js server SDK (from the stream) and by the
// client-side endpoint. Run `npm run test:setup` first.
import { init } from '@launchdarkly/node-server-sdk';
import { api, baseConfig, call, checker, flagOn, newProject, quiet, S, sleep } from '../lib.mjs';

const { check, done } = checker('Big segments');
const T = await newProject('bigseg');
const P = T.project, E = T.env;
const token = (await api('/tokens', { name: `bigseg ${P}`, role: 'writer' })).token;

let r = await call(`/segments/${P}/${E}`, { body: { key: 'vip', name: 'VIP customers', unbounded: true } });
check('big segment is created', r.status === 201 && r.data.unbounded === true, JSON.stringify(r.data));
await call(`/segments/${P}/${E}`, { body: { key: 'big-orgs', name: 'Big orgs', unbounded: true, unboundedContextKind: 'organization' } });
await call(`/segments/${P}/${E}/small`, { method: 'PUT', body: { name: 'Small', included: ['a'] } });

const N = 20000;
const csv = ['key', ...Array.from({ length: N }, (_, i) => `vip-${i}`)].join('\n');
let t0 = Date.now();
r = await call(`/segments/${P}/${E}/vip/imports`, { body: csv, raw: true, auth: token, method: 'POST' });
check(`a ${N}-key CSV uploads`, r.status === 201 && r.data.included === N, `${Date.now() - t0} ms, ${JSON.stringify(r.data).slice(0, 200)}`);

const form = new FormData();
form.append('file', new Blob(['acme\nglobex\n'], { type: 'text/csv' }), 'orgs.csv');
r = await call(`/segments/${P}/${E}/big-orgs/imports`, { body: form, raw: true, auth: token, method: 'POST' });
check('a multipart upload works', r.status === 201 && r.data.included === 2, JSON.stringify(r.data));

await api(`/flags/${P}`, { key: 'vip-banner', kind: 'boolean', clientSideAvailability: { usingEnvironmentId: true, usingMobileKey: true } });
await flagOn(P, E, 'vip-banner', baseConfig({ fallthrough: { variation: 1 }, rules: [
  { id: 'vip', clauses: [{ contextKind: 'user', attribute: 'segmentMatch', op: 'segmentMatch', values: ['vip'] }], variation: 0 },
  { id: 'org', clauses: [{ contextKind: 'user', attribute: 'segmentMatch', op: 'segmentMatch', values: ['big-orgs'] }], variation: 0 },
] }));

const client = init(T.sdkKey, { baseUri: S.base, streamUri: S.base, eventsUri: S.base, logger: quiet, sendEvents: false });
await client.waitForInitialization({ timeout: 15 });
const v = (key, kind = 'user') => client.variation('vip-banner', kind === 'user' ? { kind, key } : { kind: 'multi', user: { key: 'someone' }, [kind]: { key } }, null);
check('a member gets the segment rule', (await v('vip-4321')) === true);
check('a non-member does not', (await v('regular-1')) === false);
check('a big segment of another context kind works', (await v('acme', 'organization')) === true && (await v('initech', 'organization')) === false);

r = await call(`/segments/${P}/${E}/vip/contexts`, { body: { included: { remove: ['vip-4321'], add: ['newcomer'] }, excluded: { add: ['vip-7'] } }, auth: token });
check('members change through the API', r.status === 200 && r.data.included === N - 1 && r.data.excluded === 1, JSON.stringify(r.data));
await sleep(500);
check('removals reach the SDK', (await v('vip-4321')) === false && (await v('newcomer')) === true && (await v('vip-7')) === false);

r = await call(`/segments/${P}/${E}/vip/contexts/vip-7`);
check('membership lookup', r.status === 200 && r.data.excluded === true && r.data.included === false);
r = await call(`/segments/${P}/${E}/vip/contexts?limit=5&offset=10`);
check('members are listed a page at a time', r.status === 200 && r.data.items.length === 5 && r.data.totalCount === N - 1);

const b64 = Buffer.from(JSON.stringify({ kind: 'user', key: 'vip-99' })).toString('base64url');
const ev = await fetch(`${S.base}/sdk/evalx/${T.clientSideId}/contexts/${b64}`).then((x) => x.json());
check('client-side evaluation sees members', ev['vip-banner']?.value === true, JSON.stringify(ev['vip-banner']));

const exp = await fetch(`${S.base}/api/v2/segments/${P}/${E}/vip/export`, { headers: { Authorization: token } }).then((x) => x.text());
check('members download as CSV', exp.startsWith('key,status') && exp.includes('vip-7,excluded') && exp.split('\n').length === N + 1);

r = await call(`/segments/${P}/${E}/vip/imports`, { body: { csv: 'only-1\nonly-2', mode: 'replace' } });
check('replace mode swaps every member', r.status === 201 && r.data.included === 2 && r.data.excluded === 0, JSON.stringify(r.data));
await sleep(500);
check('replacements reach the SDK', (await v('vip-99')) === false && (await v('only-2')) === true);

check('an ordinary segment refuses member changes', (await call(`/segments/${P}/${E}/small/contexts`, { body: { included: { add: ['x'] } } })).status === 400);
r = await call(`/segments/${P}/${E}`);
const vip = r.data.items.find((s) => s.key === 'vip');
check('segment list shows member counts', vip?.memberCount === 2 && vip.unbounded === true);
const audit = await call(`/auditlog?project=${P}&kind=segment&key=vip`);
check('member changes are in the audit log', audit.data.items.some((a) => a.action === 'replace-members'));

client.close();
done();
