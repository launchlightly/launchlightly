// Creates a project for the Android SDK test and writes its keys for the Gradle run.
import { writeFileSync } from 'node:fs';
import { api, baseConfig, flagOn, newProject, S } from '../lib.mjs';

const T = await newProject('android');
const P = T.project, E = T.env;
const mk = (key, kind, variations, mobile = true) => api(`/flags/${P}`, { key, name: key, kind, variations,
  clientSideAvailability: { usingEnvironmentId: false, usingMobileKey: mobile } });
await mk('dark-mode', 'boolean');
await mk('home-layout', 'string', [{ value: 'grid' }, { value: 'list' }]);
await mk('server-only', 'string', [{ value: 'a' }, { value: 'b' }], false);
await flagOn(P, E, 'dark-mode', baseConfig({ rules: [{ id: 'pro', clauses: [{ contextKind: 'user', attribute: 'plan', op: 'in', values: ['pro'] }], variation: 0 }], fallthrough: { variation: 1 } }));
await flagOn(P, E, 'home-layout', baseConfig({ targets: [{ contextKind: 'device', values: ['pixel-9'], variation: 1 }] }));
await flagOn(P, E, 'server-only', baseConfig());
const out = new URL('./state.json', import.meta.url);
writeFileSync(out, JSON.stringify({ ...T, base: S.base, cookie: S.cookie }));
console.log(`Android test project ${P} ready`);
