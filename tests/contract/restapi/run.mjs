// Contract test for LaunchDarkly-shaped REST API responses: the fields LaunchDarkly's
// API clients require, pagination, filters, JSON Patch on LaunchDarkly paths.
import { api, call, checker, newProject } from '../lib.mjs';

const { check, done } = checker('REST API shapes');
const T = await newProject('rest');
const P = T.project;
const token = (await api('/tokens', { name: `rest ${P}`, role: 'admin' })).token;
const as = (path, opts = {}) => call(path, { ...opts, auth: token });

const has = (o, keys) => keys.every((k) => o && k in o);
let r = await as(`/projects/${P}`);
check('project has LaunchDarkly fields', has(r.data, ['_links', '_id', 'key', 'includeInSnippetByDefault', 'name', 'tags', 'environments']));
const env = r.data.environments.items[0];
check('environment has LaunchDarkly fields', has(env, ['_links', '_id', 'key', 'name', 'apiKey', 'mobileKey', 'color', 'defaultTtl', 'secureMode', 'defaultTrackEvents', 'requireComments', 'confirmChanges', 'tags', 'critical']) && /^[0-9a-f]{6}$/.test(env.color));
check('admins see the SDK key', env.apiKey.startsWith('sdk-'));
const reader = (await api('/tokens', { name: `rest reader ${P}`, role: 'reader' })).token;
check('readers do not', (await call(`/projects/${P}`, { auth: reader })).data.environments.items[0].apiKey === '');

r = await as(`/flags/${P}`, { body: { key: 'f1', name: 'F1', variations: [{ value: 'a' }, { value: 'b' }], tags: ['x'], defaults: { onVariation: 1, offVariation: 0 } } });
check('flag created without a kind is multivariate', r.status === 201 && r.data.kind === 'multivariate' && r.data.defaults.onVariation === 1, JSON.stringify(r.data).slice(0, 200));
check('flag has LaunchDarkly fields', has(r.data, ['name', 'kind', 'key', '_version', 'creationDate', 'variations', 'temporary', 'tags', '_links', 'experiments', 'customProperties', 'archived']) && r.data.variations[0]._id);
const cfg = r.data.environments.production;
check('environment config has LaunchDarkly fields', has(cfg, ['on', 'archived', 'salt', 'sel', 'lastModified', 'version', '_site', '_environmentName', 'trackEvents', 'trackEventsFallthrough']));
for (let i = 2; i <= 5; i++) await as(`/flags/${P}`, { body: { key: `f${i}`, name: `F${i}`, tags: i % 2 ? ['odd'] : [] } });

r = await as(`/flags/${P}?limit=2`);
check('flags page with limit and a next link', r.data.items.length === 2 && r.data.totalCount === 5 && r.data._links.next?.href.includes('offset=2'));
r = await as(`/flags/${P}?filter=tags:odd`);
check('filter by tag', r.data.items.length === 2);
r = await as(`/flags/${P}?filter=query:f4`);
check('filter by query', r.data.items.length === 1 && r.data.items[0].key === 'f4');
r = await as(`/flags/${P}/f1?env=test`);
check('env filter limits environments', Object.keys(r.data.environments).join() === 'test');

r = await as(`/flags/${P}/f1`, { method: 'PATCH', body: { comment: 'ld paths', patch: [
  { op: 'replace', path: '/environments/production/on', value: true },
  { op: 'add', path: '/environments/production/rules/-', value: { variation: 1, clauses: [{ attribute: 'plan', op: 'in', values: ['pro'], negate: false }] } },
  { op: 'replace', path: '/environments/production/contextTargets', value: [{ contextKind: 'org', values: ['acme'], variation: 1 }] },
  { op: 'replace', path: '/customProperties', value: { team: { name: 'Team', value: ['checkout'] } } },
  { op: 'replace', path: '/variations/0/name', value: 'A' },
] } });
const prod = r.data?.environments?.production;
check('JSON Patch on LaunchDarkly paths', r.status === 200 && prod.on && prod.rules.length === 1 && prod.rules[0]._id && prod.contextTargets[0].values[0] === 'acme'
  && r.data.customProperties.team.value[0] === 'checkout' && r.data.variations[0].name === 'A', JSON.stringify(r.data).slice(0, 300));
check('flag version goes up on settings changes', r.data._version === 2);

r = await as(`/flags/${P}/f2`, { method: 'DELETE' });
check('the API deletes flags without archiving first', r.status === 204);
r = await as(`/flags/${P}/f3`, { method: 'PATCH', body: [{ op: 'replace', path: '/archived', value: true }] });
check('archive through JSON Patch', r.data.archived === true);
check('archived flags only with filter=archived:true', (await as(`/flags/${P}`)).data.totalCount === 3 && (await as(`/flags/${P}?filter=archived:true`)).data.totalCount === 1);

r = await as(`/projects/${P}`, { method: 'PATCH', body: [{ op: 'replace', path: '/tags', value: ['shop'] }, { op: 'replace', path: '/name', value: 'Renamed' }] });
check('project JSON Patch', r.data.name === 'Renamed' && r.data.tags[0] === 'shop');
r = await as(`/projects/${P}/environments/test`, { method: 'PATCH', body: [{ op: 'replace', path: '/color', value: 'ff0000' }, { op: 'replace', path: '/critical', value: true }] });
check('environment JSON Patch', r.data.color === 'ff0000' && r.data.critical === true);
r = await as(`/projects/${P}/environments`, { body: { key: 'qa', name: 'QA', color: '00ff00', tags: ['q'] } });
check('environment created with LaunchDarkly fields', r.status === 201 && r.data.apiKey.startsWith('sdk-') && r.data.tags[0] === 'q');

r = await as(`/segments/${P}/production`, { body: { key: 's1', name: 'S1', tags: ['t'] } });
check('segment created by POST', r.status === 201 && has(r.data, ['name', 'tags', 'creationDate', 'lastModifiedDate', 'key', '_links', 'rules', 'version', 'deleted', 'generation']));
r = await as(`/segments/${P}/production/s1`, { method: 'PATCH', body: [{ op: 'add', path: '/included/-', value: 'u1' }, { op: 'add', path: '/rules/-', value: { clauses: [{ attribute: 'country', op: 'in', values: ['NL'], negate: false }] } }] });
check('segment JSON Patch', r.data.included[0] === 'u1' && r.data.rules[0]._id, JSON.stringify(r.data).slice(0, 200));

r = await as('/members', { body: [{ email: `m-${P}@launchlightly.test`, firstName: 'M', role: 'reader' }] });
check('members added as a list', r.status === 201 && r.data.items[0]._pendingInvite === false && r.data._links);
r = await as(`/members/${r.data.items[0]._id}`, { method: 'PATCH', body: [{ op: 'replace', path: '/role', value: 'writer' }] });
check('member JSON Patch', r.data.role === 'writer');
r = await as('/caller-identity');
check('caller identity', r.data.authKind === 'token' && r.data.memberId);
done();
