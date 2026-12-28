// Contract test for team features: custom roles (LaunchDarkly's policy language), teams,
// approvals, comments required, and OpenID Connect single sign-on against a mock provider.
// Single sign-on needs these in .dev.vars: OIDC_ISSUER=http://127.0.0.1:8798
// OIDC_CLIENT_ID=launchlightly-test OIDC_CLIENT_SECRET=test-client-secret OIDC_ALLOWED_DOMAINS=launchlightly.test
import { api, baseConfig, call, checker, flagOn, newProject, S } from '../lib.mjs';
import { startOidc } from './oidc-mock.mjs';

const { check, done } = checker('Team features');
const T = await newProject('access');
const P = T.project;
const t = Date.now().toString(36);
for (const key of ['checkout', 'payments']) await api(`/flags/${P}`, { key, kind: 'boolean', tags: key === 'payments' ? ['protected'] : [] });
for (const e of ['production', 'test']) for (const f of ['checkout', 'payments']) await flagOn(P, e, f, baseConfig({ on: false }));

const member = async (role, customRoles = []) => {
  const r = await api('/members', [{ email: `${role}-${Math.random().toString(36).slice(2, 8)}-${t}@launchlightly.test`, role, customRoles }]);
  const m = r.items[0];
  const login = await fetch(`${S.base}/api/v2/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: m.email, password: m.temporaryPassword }) });
  return { ...m, cookie: (login.headers.get('set-cookie') ?? '').split(';')[0] };
};
const as = (m, path, opts = {}) => fetch(`${S.base}/api/v2${path}`, { method: opts.method ?? (opts.body ? 'POST' : 'GET'),
  headers: { 'Content-Type': opts.type ?? 'application/json', Cookie: m.cookie }, body: opts.body ? JSON.stringify(opts.body) : undefined })
  .then(async (r) => ({ status: r.status, data: await r.json().catch(() => null) }));
const toggle = (m, env, flag, on, comment) => as(m, `/flags/${P}/${flag}/environments/${env}/toggle`, { body: { on, comment } });

// ---- custom roles ----
let r = await call('/roles', { body: { key: `prod-toggler-${t}`, name: 'Production toggler', policy: [
  { effect: 'allow', actions: ['updateOn'], resources: [`proj/${P}:env/production:flag/*`] },
] } });
check('custom role is created', r.status === 201 && r.data._id && r.data.policy.length === 1, JSON.stringify(r.data));
check('a bad policy is refused', (await call('/roles', { body: { key: `bad-${t}`, policy: [{ effect: 'maybe', actions: ['*'], resources: ['proj/*'] }] } })).status === 400);
const toggler = await member('reader', [`prod-toggler-${t}`]);
check('member gets the custom role', toggler.customRoles[0] === `prod-toggler-${t}`);
check('the role allows toggling in production', (await toggle(toggler, 'production', 'checkout', true)).status === 200);
check('but not in test', (await toggle(toggler, 'test', 'checkout', true)).status === 403);
r = await as(toggler, `/flags/${P}/checkout/environments/production`, { method: 'PUT', body: { config: baseConfig({ on: true, rules: [{ id: 'r', clauses: [{ attribute: 'k', op: 'in', values: ['x'] }], variation: 0 }] }) } });
check('and not changing rules', r.status === 403, JSON.stringify(r.data));
check('plain readers still cannot toggle', (await toggle(await member('reader'), 'production', 'checkout', false)).status === 403);

await call('/roles', { body: { key: `no-protected-${t}`, name: 'Hands off protected flags', policy: [
  { effect: 'deny', actions: ['*'], resources: [`proj/${P}:env/*:flag/*;protected`] },
] } });
const writer = await member('writer', [`no-protected-${t}`]);
check('a deny wins over the writer role', (await toggle(writer, 'test', 'payments', true)).status === 403 && (await toggle(writer, 'test', 'checkout', true)).status === 200);

// ---- teams ----
const plain = await member('reader');
r = await call('/teams', { body: { key: `release-${t}`, name: 'Release team', memberIDs: [plain._id], customRoleKeys: [`prod-toggler-${t}`] } });
check('team is created with members and roles', r.status === 201 && r.data.members.totalCount === 1 && r.data.roles.items[0].key === `prod-toggler-${t}`, JSON.stringify(r.data));
check('team members get the team roles', (await toggle(plain, 'production', 'checkout', false)).status === 200);
r = await call(`/members?filter=team:release-${t}`);
check('members can be listed by team', r.data.items.length === 1 && r.data.items[0]._id === plain._id);
r = await call(`/teams/release-${t}`, { method: 'PATCH', body: { instructions: [{ kind: 'removeMembers', values: [plain._id] }, { kind: 'updateName', value: 'Releases' }] } });
check('team semantic patch', r.data.name === 'Releases' && r.data.members.totalCount === 0);
check('leaving the team removes the role', (await toggle(plain, 'production', 'checkout', true)).status === 403);
check('a role in use cannot be deleted', (await call(`/roles/prod-toggler-${t}`, { method: 'DELETE' })).status === 400);

// ---- approvals ----
await call(`/projects/${P}/environments/production`, { method: 'PATCH', body: [{ op: 'replace', path: '/approvalSettings', value: { required: true, minNumApprovals: 1 } }] });
const author = await member('writer');
const reviewer = await member('writer');
r = await toggle(author, 'production', 'checkout', true);
check('direct changes need approval', r.status === 403 && r.data.code === 'approval_required', JSON.stringify(r.data));
const AR = `/projects/${P}/flags/checkout/environments/production/approval-requests`;
r = await as(author, AR, { body: { description: 'Launch checkout', instructions: [{ kind: 'turnFlagOn' }, { kind: 'addTargets', contextKind: 'user', values: ['vip'], variation: 0 }] } });
check('approval request is created', r.status === 201 && r.data.reviewStatus === 'pending', JSON.stringify(r.data));
const id = r.data._id;
check('you cannot approve your own request', (await as(author, `${AR}/${id}/reviews`, { body: { kind: 'approve' } })).status === 403);
check('it cannot be applied before approval', (await as(author, `${AR}/${id}/apply`, { body: {} })).status === 400);
r = await as(reviewer, `${AR}/${id}/reviews`, { body: { kind: 'approve', comment: 'ship it' } });
check('another writer approves', r.data.reviewStatus === 'approved');
r = await as(author, `${AR}/${id}/apply`, { body: { comment: 'go' } });
check('the approved change applies', r.status === 200 && r.data.status === 'completed', JSON.stringify(r.data));
const flag = (await call(`/flags/${P}/checkout`)).data.environments.production;
check('the flag has the change', flag.on === true && flag.targets[0].values[0] === 'vip');
const audit = (await call(`/auditlog?project=${P}&key=checkout`)).data.items;
check('the audit log names the requester and who applied it', audit.some((a) => a.action === 'apply-approval' && a.actor.name.includes('approved, applied by')));
const fe = (await call(`/flags/${P}/checkout`, { })).data.environments.production;
r = await as(author, AR, { body: { description: 'Whole config', config: { ...fe, on: false } } });
await as(reviewer, `${AR}/${r.data._id}/reviews`, { body: { kind: 'decline', comment: 'not now' } });
const declined = await as(author, `${AR}/${r.data._id}`);
check('a declined request shows as declined', declined.data.reviewStatus === 'declined');
check('the list shows pending and recent requests', (await call(`/projects/${P}/environments/production/approval-requests`)).data.items.length === 2);

// ---- comments required ----
await call(`/projects/${P}/environments/test`, { method: 'PATCH', body: [{ op: 'replace', path: '/requireComments', value: true }] });
check('changes need a comment when required', (await toggle(author, 'test', 'checkout', false)).status === 400 && (await toggle(author, 'test', 'checkout', false, 'because')).status === 200);

// ---- single sign-on ----
const state = await (await fetch(`${S.base}/api/v2/auth/state`)).json();
if (!state.sso?.enabled) {
  check('single sign-on is configured for this test run (OIDC_* in .dev.vars)', false);
} else {
  const idp = await startOidc();
  const signIn = async (user) => {
    idp.state.next = user;
    const start = await fetch(`${S.base}/api/v2/auth/oidc/start`, { redirect: 'manual' });
    const cookie = (start.headers.getSetCookie().find((x) => x.startsWith('fw_oidc=')) ?? '').split(';')[0];
    const auth = await fetch(start.headers.get('location'), { redirect: 'manual' });
    const cb = await fetch(auth.headers.get('location'), { redirect: 'manual', headers: { Cookie: cookie } });
    const session = (cb.headers.getSetCookie().find((x) => x.startsWith('fw_session=')) ?? '').split(';')[0];
    const me = await (await fetch(`${S.base}/api/v2/auth/state`, { headers: { Cookie: session } })).json();
    return { location: cb.headers.get('location'), me };
  };
  const email = `sso-${t}@launchlightly.test`;
  let res = await signIn({ sub: `u-${t}`, email, name: 'Sso Person' });
  check('first sign-in creates a reader', res.me.user?.email === email && res.me.user.role === 'reader', JSON.stringify(res));
  const id1 = res.me.user?.id;
  res = await signIn({ sub: `u-${t}`, email, name: 'Sso Person' });
  check('the next sign-in finds the same member', res.me.user?.id === id1);
  res = await signIn({ sub: `x-${t}`, email: `someone-${t}@elsewhere.test` });
  check('other email domains are refused', !res.me.user && res.location.includes('sso-error'));
  res = await signIn({ sub: `f-${t}`, email: `forged-${t}@launchlightly.test`, forged: true });
  check('a token with a bad signature is refused', !res.me.user && decodeURIComponent(res.location).includes('signature'));
  res = await signIn({ sub: `v-${t}`, email: `unverified-${t}@launchlightly.test`, verified: false });
  check('unverified emails are refused', !res.me.user);
  idp.server.close();
}
done();
