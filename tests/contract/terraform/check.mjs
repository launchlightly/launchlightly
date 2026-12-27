// Checks what Terraform made, through Flagwire's API and the Node.js server SDK.
import { init } from '@launchdarkly/node-server-sdk';
import { call, checker, quiet, S } from '../lib.mjs';

const [P, mode] = process.argv.slice(2);
const { check, done } = checker('Terraform result');
const project = await call(`/projects/${P}`);
if (mode === '--gone') {
  check('destroy removed the project', project.status === 404);
  const member = (await call('/members')).data.items.find((m) => m.email === `${P}@flagwire.test`);
  check('destroy removed the team member', !member);
  check('destroy removed the role and team', (await call(`/roles/${P}-toggler`)).status === 404 && (await call(`/teams/${P}-release`)).status === 404);
  done();
} else if (mode === '--changed') {
  const project2 = project.data.environments.items.find((e) => e.key === 'staging');
  check('environment change applied', project2.name === 'Staging 2' && project2.color === '0ea5e9');
  const flag = (await call(`/flags/${P}/new-checkout`)).data;
  check('flag changes applied', flag.name === 'New checkout (v2)' && flag.tags.includes('v2'));
  const prod = flag.environments.production;
  check('targeting changes applied', prod.targets[0].values.length === 3 && prod.rules[1].rollout.variations[0].weight === 100000);
  check('segment change applied', (await call(`/segments/${P}/production/beta-testers`)).data.included.includes('user-9'));
  check('team change applied', (await call(`/teams/${P}-release`)).data.name === 'Release team (v2)');
  done();
} else {
  check('project has the three environments', project.data.environments.items.map((e) => e.key).sort().join() === 'production,qa,staging');
  const qa = project.data.environments.items.find((e) => e.key === 'qa');
  check('environment settings were stored', qa.secureMode && qa.defaultTtl === 5 && qa.requireComments && qa.color === '6366f1' && qa.tags[0] === 'qa');
  const flag = (await call(`/flags/${P}/new-checkout`)).data;
  check('flag settings were stored', flag.tags.length === 2 && flag.defaults.offVariation === 1 && flag.customProperties['jira.issues']?.value[0] === 'SHOP-1');
  const seg = (await call(`/segments/${P}/production/beta-testers`)).data;
  check('segment was stored', seg.included.length === 2 && seg.rules.length === 1 && seg.includedContexts[0]?.contextKind === 'organization');
  const team = (await call(`/teams/${P}-release`)).data;
  check('team with member and role', team.members?.totalCount === 1 && team.roles?.items[0]?.key === `${P}-toggler`, JSON.stringify(team));
  const role = (await call(`/roles/${P}-toggler`)).data;
  check('custom role policy stored', role.policy?.[0]?.actions?.[0] === 'updateOn');
  const prod = project.data.environments.items.find((e) => e.key === 'production');
  const client = init(prod.apiKey, { baseUri: S.base, streamUri: S.base, eventsUri: S.base, logger: quiet, sendEvents: false });
  await client.waitForInitialization({ timeout: 10 });
  const v = (ctx) => client.variation('new-checkout', ctx, null);
  check('targets work', (await v({ kind: 'user', key: 'vip-2' })) === true);
  check('context targets work', (await v({ kind: 'organization', key: 'acme' })) === true);
  check('segment rule works', (await v({ kind: 'user', key: 'someone', country: 'NL' })) === true && (await v({ kind: 'user', key: 'user-1' })) === true);
  check('fallthrough works', (await v({ kind: 'user', key: 'someone-else', country: 'FR' })) === false);
  let on = 0;
  for (let i = 0; i < 400; i++) if (await v({ kind: 'user', key: `u${i}`, email: `u${i}@example.com` })) on++;
  check('rollout rule splits about 60/40', on > 200 && on < 280, String(on));
  client.close();
  done();
}
