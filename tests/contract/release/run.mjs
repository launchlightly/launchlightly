// Contract test for release features: flag statuses, migration flags with the Node.js SDK's
// migration API, progressive and guarded rollouts, holdouts and release pipelines.
import { init, createMigration, LDMigrationSuccess, LDMigrationError } from '@launchdarkly/node-server-sdk';
import { api, baseConfig, call, checker, flagOn, newProject, quiet, S, sleep } from '../lib.mjs';

const { check, done } = checker('Release features');
const T = await newProject('release');
const P = T.project;
const E = 'test';
const sdkOpts = { baseUri: S.base, streamUri: S.base, eventsUri: S.base, logger: quiet, flushInterval: 0.3 };
const sdk = init(T.sdkKey, sdkOpts);
await sdk.waitForInitialization({ timeout: 10 });
const user = (i) => ({ kind: 'user', key: `user-${i}` });
const waitUntil = async (fn, ms = 15000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn(); if (v) return v; await sleep(250); } return null; };
const envCfg = async (flag, env = E) => (await api(`/flags/${P}/${flag}`)).environments[env];

// ---- flag statuses ----
await api(`/flags/${P}`, { key: 'banner', kind: 'boolean' });
let r = await call(`/flag-statuses/${P}/${E}/banner`);
check('a flag nobody evaluated yet is new', r.status === 200 && r.data.name === 'new', JSON.stringify(r.data));
await flagOn(P, E, 'banner', baseConfig({ fallthrough: { variation: 0 } }));
await sleep(300);
for (let i = 0; i < 20; i++) await sdk.variation('banner', user(i), false);
await sdk.flush();
r = await waitUntil(async () => { const x = await call(`/flag-statuses/${P}/${E}/banner`); return x.data?.name === 'launched' ? x : null; }, 8000);
check('a flag serving one variation is launched', r?.data?.name === 'launched' && !!r.data.lastRequested, JSON.stringify(r?.data));
await flagOn(P, E, 'banner', baseConfig({ fallthrough: { rollout: { variations: [{ variation: 0, weight: 50000 }, { variation: 1, weight: 50000 }] } } }));
await sleep(300);
for (let i = 0; i < 40; i++) await sdk.variation('banner', user(i), false);
await sdk.flush();
r = await waitUntil(async () => { const x = await call(`/flag-statuses/${P}/${E}/banner`); return x.data?.name === 'active' ? x : null; }, 8000);
check('a flag serving several variations is active', r?.data?.name === 'active');
r = await call(`/flag-statuses/${P}/${E}`);
check('statuses list every flag', r.data.items.some((i) => i.key === 'banner' && i._links?.parent));
r = await call(`/flag-status/${P}/banner`);
check('status across environments', r.data.environments?.production?.name === 'new' && r.data.environments?.test?.name === 'active' && r.data.readyToArchive === false, JSON.stringify(r.data));

// ---- migration flags ----
r = await call(`/flags/${P}`, { body: { key: 'db-move', name: 'Move to new database', purpose: 'migration', migrationSettings: { contextKind: 'user', stageCount: 6, checkRatio: 1 } } });
check('a migration flag is created with six stages', r.status === 201 && r.data.purpose === 'migration' && r.data.variations.map((v) => v.value).join() === 'off,dualwrite,shadow,live,rampdown,complete', JSON.stringify(r.data?.variations));
await flagOn(P, E, 'db-move', baseConfig({ fallthrough: { variation: 2 }, offVariation: 0 }));
await sleep(500);
const raw = await fetch(`${S.base}/sdk/latest-flags/db-move`, { headers: { Authorization: T.sdkKey } }).then((x) => x.json());
check('the SDK payload marks it as a migration flag', raw.migration && raw.migration.checkRatio === 1, JSON.stringify(raw.migration));
const migration = createMigration(sdk, {
  latencyTracking: true, errorTracking: true,
  readOld: async (i) => LDMigrationSuccess(`row-${i}`),
  readNew: async (i) => (i % 10 === 0 ? LDMigrationError(new Error('new db down')) : LDMigrationSuccess(i % 4 === 1 ? 'different' : `row-${i}`)),
  writeOld: async (i) => LDMigrationSuccess(i),
  writeNew: async (i) => LDMigrationSuccess(i),
  check: (a, b) => a === b,
});
let stage = '';
for (let i = 0; i < 20; i++) { const res = await migration.read('db-move', user(i), 'off', i); stage = res.origin; }
for (let i = 0; i < 10; i++) await migration.write('db-move', user(i), 'off', i);
await sdk.flush();
const metrics = await waitUntil(async () => { const x = await call(`/projects/${P}/flags/db-move/environments/${E}/migration-metrics`); return x.data?.items?.length >= 2 ? x.data : null; }, 8000);
const reads = metrics?.items?.find((x) => x.stage === 'shadow' && x.operation === 'read');
const writes = metrics?.items?.find((x) => x.stage === 'shadow' && x.operation === 'write');
check('migration reads are counted with both sides invoked', reads?.count === 20 && reads.invoked.old === 20 && reads.invoked.new === 20, JSON.stringify(reads));
check('errors on the new side are counted', reads?.errors.new === 2 && reads.errors.old === 0);
check('consistency checks find the mismatches', reads?.consistency.checks >= 15 && reads.consistency.inconsistent >= 4 && reads.consistency.rate < 1, JSON.stringify(reads?.consistency));
check('latency is measured', typeof reads?.latencyMs.old === 'number' && typeof reads?.latencyMs.new === 'number');
check('writes in shadow go to both sides', writes?.count === 10 && writes.invoked.old === 10 && writes.invoked.new === 10, JSON.stringify(writes));
r = await call(`/flags/${P}/db-move`, { method: 'PATCH', body: { migrationSettings: { checkRatio: 10 } } });
await sleep(400);
const raw2 = await fetch(`${S.base}/sdk/latest-flags/db-move`, { headers: { Authorization: T.sdkKey } }).then((x) => x.json());
check('the check ratio can be changed', r.status === 200 && raw2.migration?.checkRatio === 10, JSON.stringify(raw2.migration));

// ---- progressive rollout ----
await api(`/flags/${P}`, { key: 'new-search', kind: 'boolean' });
await flagOn(P, E, 'new-search', baseConfig({ fallthrough: { variation: 1 } }));
const rpath = `/projects/${P}/flags/new-search/environments/${E}/rollouts`;
r = await call(rpath, { body: { kind: 'progressive', variation: 0, stages: [{ allocation: 20000, durationMillis: 2000 }, { allocation: 60000, durationMillis: 2000 }] } });
check('a progressive rollout starts', r.status === 201 && r.data.status === 'running' && r.data.currentAllocation === 20000, JSON.stringify(r.data));
const pr = r.data;
await sleep(500);
const share = async (flag) => { let on = 0; const who = new Set(); for (let i = 0; i < 500; i++) if (await sdk.variation(flag, user(i), false)) { on++; who.add(i); } return { on, who }; };
const s1 = await share('new-search');
check('about 20% get the new variation', s1.on > 70 && s1.on < 130, String(s1.on));
r = await waitUntil(async () => { const x = await call(`${rpath}/${pr._id}`); return x.data.currentAllocation === 60000 ? x : null; }, 6000);
await sleep(400);
const s2 = await share('new-search');
check('the rollout steps up to 60% on schedule', !!r && s2.on > 250 && s2.on < 350, String(s2.on));
check('people who had it keep it as the rollout grows', [...s1.who].every((i) => s2.who.has(i)));
r = await waitUntil(async () => { const x = await call(`${rpath}/${pr._id}`); return x.data.status === 'completed' ? x : null; }, 8000);
await sleep(400);
check('the rollout completes and serves the new variation to everyone', !!r && (await envCfg('new-search')).fallthrough.variation === 0 && (await share('new-search')).on === 500);

// ---- guarded rollout: regression rolls back ----
await api(`/metrics/${P}`, { key: 'signup', name: 'Sign-up', kind: 'custom', eventKey: 'signed-up', isNumeric: false, successCriteria: 'HigherThanBaseline' });
await api(`/flags/${P}`, { key: 'new-signup', kind: 'boolean' });
await flagOn(P, E, 'new-signup', baseConfig({ fallthrough: { variation: 1 } }));
const gpath = `/projects/${P}/flags/new-signup/environments/${E}/rollouts`;
r = await call(gpath, { body: { kind: 'guarded', variation: 0, stages: [{ allocation: 50000, durationMillis: 600000 }], metrics: [{ key: 'signup', regressionThreshold: 0.1 }], minSampleSize: 50, checkIntervalMillis: 1000 } });
check('a guarded rollout starts', r.status === 201 && r.data.kind === 'guarded', JSON.stringify(r.data));
const gr = r.data;
r = await call(`/projects/${P}/environments/${E}/experiments`);
check('its measuring experiment is hidden from the experiments list', !r.data.items.some((x) => x.key.startsWith('guarded-')));
await sleep(500);
for (let i = 0; i < 400; i++) {
  const v = await sdk.variation('new-signup', user(i), false);
  if (v ? i % 10 < 1 : i % 10 < 6) sdk.track('signed-up', user(i));
}
await sdk.flush();
r = await waitUntil(async () => { const x = await call(`${gpath}/${gr._id}`); return x.data.status !== 'running' ? x : null; }, 20000);
check('a regression rolls the release back', r?.data?.status === 'rolled_back' && r.data.result?.metric === 'signup' && r.data.result.worseBy > 0.1, JSON.stringify(r?.data?.result ?? r?.data?.status));
await sleep(400);
check('everyone is back on the control variation', (await envCfg('new-signup')).fallthrough.variation === 1 && (await share('new-signup')).on === 0);
const audit = await api(`/auditlog?project=${P}&kind=flag&key=new-signup&limit=3`);
check('the rollback is in the audit log with the reason', audit.items.some((a) => /rolled back: signup got/.test(a.comment)), audit.items.map((a) => a.comment).join(' | '));

// A healthy guarded rollout finishes.
await api(`/flags/${P}`, { key: 'new-footer', kind: 'boolean' });
await flagOn(P, E, 'new-footer', baseConfig({ fallthrough: { variation: 1 } }));
const fpath = `/projects/${P}/flags/new-footer/environments/${E}/rollouts`;
r = await call(fpath, { body: { kind: 'guarded', variation: 0, stages: [{ allocation: 50000, durationMillis: 3000 }], metrics: [{ key: 'signup' }], minSampleSize: 50, checkIntervalMillis: 1000 } });
const fr = r.data;
await sleep(400);
for (let i = 0; i < 300; i++) { await sdk.variation('new-footer', user(i), false); if (i % 2 === 0) sdk.track('signed-up', user(i)); }
await sdk.flush();
r = await waitUntil(async () => { const x = await call(`${fpath}/${fr._id}`); return x.data.status !== 'running' ? x : null; }, 12000);
check('a guarded rollout with no regression completes', r?.data?.status === 'completed', JSON.stringify(r?.data?.result ?? r?.data?.status));
r = await call(`${fpath}/${fr._id}`);
check('its metric results are shown', Array.isArray(r.data.metricResults) && r.data.metricResults[0]?.treatments?.length === 2);
r = await call(rpath, { body: { kind: 'guarded', variation: 0, metrics: [] } });
check('a guarded rollout needs a metric', r.status === 400);

// ---- holdouts ----
r = await call(`/projects/${P}/environments/${E}/holdouts`, { body: { key: 'q1', name: 'Q1 holdout', holdoutamount: '30', randomizationunit: 'user' } });
check('a holdout is created with its deciding flag', r.status === 201 && r.data.flagKey === 'holdout-q1' && r.data.status === 'enabled', JSON.stringify(r.data));
await api(`/flags/${P}`, { key: 'pricing', kind: 'boolean' });
await flagOn(P, E, 'pricing', baseConfig({ fallthrough: { variation: 1 } }));
await api(`/projects/${P}/environments/${E}/experiments`, { key: 'pricing-test', name: 'Pricing', flagKey: 'pricing', holdoutKey: 'q1',
  treatments: [{ name: 'Old', variation: 1, allocationPercent: 50, baseline: true }, { name: 'New', variation: 0, allocationPercent: 50 }], metrics: ['signup'] });
r = await call(`/projects/${P}/environments/${E}/experiments/pricing-test/start`, { body: {} });
check('an experiment in the holdout starts', r.status === 200 && r.data.holdoutKey === 'q1', JSON.stringify(r.data));
await sleep(500);
let held = 0, inNew = 0;
const heldKeys = new Set();
for (let i = 0; i < 400; i++) {
  const h = await sdk.variation('holdout-q1', user(i), 'included');
  const v = await sdk.variation('pricing', user(i), false);
  if (h === 'holdout') { held++; heldKeys.add(i); if (v) inNew++; }
}
await sdk.flush();
check('about 30% are held out', held > 90 && held < 150, String(held));
check('held-out contexts never get the new variation', inNew === 0);
const results = await waitUntil(async () => {
  const x = await call(`/projects/${P}/environments/${E}/experiments/pricing-test/results?metric=signup`);
  const n = (x.data?.treatments ?? []).reduce((s, t) => s + t.exposures, 0);
  return n >= 400 - held - 5 ? x.data : null;
}, 8000);
const exposed = (results?.treatments ?? []).reduce((s, t) => s + t.exposures, 0);
check('only contexts outside the holdout are exposed', exposed === 400 - held, `${exposed} exposed, ${held} held out`);
r = await call(`/projects/${P}/environments/${E}/holdouts/q1`, { method: 'PATCH', body: { instructions: [{ kind: 'endHoldout' }] } });
check('a holdout cannot end while its experiment runs', r.status === 400);
await api(`/projects/${P}/environments/${E}/experiments/pricing-test/stop`, {});
check('stopping the experiment removes the holdout prerequisite', !(await envCfg('pricing')).prerequisites?.some((q) => q.key === 'holdout-q1'));
r = await call(`/projects/${P}/environments/${E}/holdouts/q1`, { method: 'PATCH', body: { instructions: [{ kind: 'endHoldout' }] } });
check('the holdout ends', r.status === 200 && r.data.status === 'ended' && r.data.experiments[0]?.key === 'pricing-test');

// ---- release pipelines ----
r = await call(`/projects/${P}/release-pipelines`, { body: { key: 'standard', name: 'Standard release', phases: [
  { name: 'Testing', audiences: [{ environmentKey: 'test', name: 'Test' }] },
  { name: 'Production', audiences: [{ environmentKey: 'production', name: 'Production', configuration: { releaseStrategy: 'progressive-rollout', stages: [{ allocation: 50000, durationMillis: 1500 }] } }] },
] } });
check('a release pipeline is created', r.status === 201 && r.data.phases.length === 2 && r.data.phases[0].id && r.data.phases[1].audiences[0].environment.key === 'production', JSON.stringify(r.data));
await api(`/flags/${P}`, { key: 'checkout-v2', kind: 'boolean' });
r = await call(`/projects/${P}/flags/checkout-v2/release`, { method: 'PUT', body: { releasePipelineKey: 'standard' } });
check('a flag joins the pipeline', r.status === 201 && r.data.phases.every((p) => p.status === 'not_started'), JSON.stringify(r.data));
const [ph1, ph2] = r.data.phases;
const phase = (id, status) => call(`/projects/${P}/flags/checkout-v2/release/phases/${id}`, { method: 'PUT', body: { status } });
r = await phase(ph2._id, 'active');
check('a later phase cannot start first', r.status === 400);
r = await phase(ph1._id, 'active');
const tcfg = await envCfg('checkout-v2');
check('starting the first phase releases to the test environment', r.status === 200 && tcfg.on === true && tcfg.fallthrough.variation === 0 && (await envCfg('checkout-v2', 'production')).on === false);
r = await phase(ph1._id, 'complete');
check('the first phase completes', r.status === 200 && r.data.phases[0].complete === true);
r = await phase(ph2._id, 'active');
check('the production phase starts a progressive rollout', r.status === 200 && r.data.phases?.[1]?._audiences[0].status === 'rolling_out', JSON.stringify(r.data.phases?.[1] ?? r.data));
r = await phase(ph2._id, 'complete');
check('a phase cannot complete while its rollout runs', r.status === 400);
r = await waitUntil(async () => { const x = await call(`/flags/${P}/checkout-v2/release`); return x.data.phases[1]._audiences[0].status === 'released' ? x : null; }, 8000);
check('the production rollout finishes', !!r && (await envCfg('checkout-v2', 'production')).fallthrough.variation === 0);
r = await phase(ph2._id, 'complete');
check('the last phase completes', r.status === 200 && r.data.phases.every((p) => p.complete));
r = await call(`/projects/${P}/release-pipelines/standard/releases`);
check('the pipeline lists its flags', r.data.items.some((x) => x.flagKey === 'checkout-v2'));
r = await call(`/projects/${P}/release-pipelines/standard`, { method: 'DELETE' });
check('a pipeline with flags cannot be deleted', r.status === 400);
await call(`/flags/${P}/checkout-v2/release`, { method: 'DELETE' });
r = await call(`/projects/${P}/release-pipelines/standard`, { method: 'DELETE' });
check('an empty pipeline is deleted', r.status === 204);

await sdk.close();
done();
