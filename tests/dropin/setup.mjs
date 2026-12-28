// Creates the test flags and segments through LaunchDarkly's REST API. Pointed at
// LaunchDarkly it prepares the reference project; pointed at LaunchLightly it shows
// whether the same script works there.
import { flags, segments } from './fixtures.mjs';
import { loadConfig, rest, SEMANTIC } from './config.mjs';

const target = process.argv.find((a) => a.startsWith('--target='))?.slice(9) ?? 'launchdarkly';
const reset = process.argv.includes('--reset');
const c = loadConfig(target);
const api = rest(c);
const P = c.PROJECT_KEY, E = c.ENV_KEY;

const existing = (await api(`/flags/${P}/${flags[0].key}`, { ok: [404] })).status === 200;
if (existing && !reset) {
  console.error('The test flags already exist. Recreating them changes rollout salts, so it needs --reset, then a new record and import.');
  process.exit(1);
}
for (const f of [...flags].reverse()) await api(`/flags/${P}/${f.key}`, { method: 'DELETE', ok: [404] });
for (const s of [...segments].reverse()) await api(`/segments/${P}/${E}/${s.key}`, { method: 'DELETE', ok: [404] });

for (const s of segments) {
  await api(`/segments/${P}/${E}`, { method: 'POST', body: { key: s.key, name: s.key } });
  await api(`/segments/${P}/${E}/${s.key}`, { method: 'PATCH', body: { patch: [
    { op: 'replace', path: '/included', value: s.included },
    ...s.rules.map((r, i) => ({ op: 'add', path: `/rules/${i}`, value: r })),
  ] } });
}

for (const f of flags) {
  const client = f.clientSide !== false;
  const { data } = await api(`/flags/${P}`, { method: 'POST', body: {
    key: f.key, name: f.key, variations: f.variations.map((value) => ({ value })),
    clientSideAvailability: { usingEnvironmentId: client, usingMobileKey: client },
    defaults: { onVariation: f.fallthrough.variation ?? 0, offVariation: f.off ?? f.variations.length - 1 },
  } });
  const id = (i) => data.variations[i]._id;
  const serve = (s) => (s.weights
    ? { rolloutWeights: Object.fromEntries(s.weights.map((w, i) => [id(i), w])), rolloutContextKind: 'user', ...(s.bucketBy ? { rolloutBucketBy: s.bucketBy } : {}) }
    : { variationId: id(s.variation) });
  const instructions = [
    { kind: 'updateFallthroughVariationOrRollout', ...serve(f.fallthrough) },
    { kind: 'updateOffVariation', variationId: id(f.off ?? f.variations.length - 1) },
    ...(f.targets ?? []).map((t) => ({ kind: 'addTargets', contextKind: t.contextKind ?? 'user', values: t.values, variationId: id(t.variation) })),
    ...(f.rules ?? []).map((r) => ({ kind: 'addRule', clauses: r.clauses, ...serve(r) })),
  ];
  for (const p of f.prerequisites ?? []) {
    const other = (await api(`/flags/${P}/${p.key}`)).data;
    instructions.push({ kind: 'addPrerequisite', key: p.key, variationId: other.variations[p.variation]._id });
  }
  if (!f.isOff) instructions.push({ kind: 'turnFlagOn' });
  await api(`/flags/${P}/${f.key}`, { method: 'PATCH', type: SEMANTIC, body: { environmentKey: E, instructions } });
  console.log(`created ${f.key}`);
}
console.log(`\n${flags.length} flags and ${segments.length} segments are in ${P}/${E}`);
