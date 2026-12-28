// Prepares a running LaunchLightly for the SDK contract tests, through the real dashboard API:
// signs in (doing first-run setup if needed), creates a fresh project with test flags and
// a segment, and writes the keys to tests/contract/.state.json for every language's test.
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const BASE = process.env.LAUNCHLIGHTLY_URL ?? 'http://127.0.0.1:8787';
const TOKEN = process.env.LAUNCHLIGHTLY_BOOTSTRAP_TOKEN ?? 'local-bootstrap-token';
const EMAIL = 'contract@launchlightly.test';
const PASSWORD = 'contract-test-password';
let cookie = '';

async function api(path, body, method) {
  const res = await fetch(`${BASE}/api/v2${path}`, {
    method: method ?? (body ? 'POST' : 'GET'),
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: body ? JSON.stringify(body) : undefined,
  });
  const set = res.headers.get('set-cookie');
  if (set) cookie = set.split(';')[0];
  const data = res.status === 204 ? null : await res.json();
  if (!res.ok) throw new Error(`${method ?? (body ? 'POST' : 'GET')} ${path}: ${res.status} ${JSON.stringify(data)}`);
  return data;
}

export async function setup() {
  const state = await api('/auth/state');
  if (state.setupRequired) await api('/auth/setup', { token: TOKEN, email: EMAIL, name: 'Contract tests', password: PASSWORD });
  else await api('/auth/login', { email: EMAIL, password: PASSWORD });

  const project = `contract-${Date.now().toString(36)}`;
  const created = await api('/projects', { key: project, name: 'Contract tests' });
  const env = 'test';
  const envInfo = created.environments.find((e) => e.key === env);
  const put = (flag, config) => api(`/flags/${project}/${flag}/environments/${env}`, { config }, 'PUT');

  await api(`/segments/${project}/${env}/beta-users`, {
    name: 'Beta users', included: ['user-1', 'user-2'], excluded: ['user-3'],
    rules: [{ id: 'seg-rule-1', clauses: [{ contextKind: 'user', attribute: 'country', op: 'in', values: ['IN'] }], weight: 50000, bucketBy: 'key' }],
  }, 'PUT');

  await api(`/flags/${project}`, { key: 'spike-flag', name: 'Spike flag', kind: 'boolean', clientSideAvailability: { usingEnvironmentId: true, usingMobileKey: true } });
  await put('spike-flag', {
    on: false, prerequisites: [], targets: [], offVariation: 1, fallthrough: { variation: 0 },
    rules: [{ id: 'rule-example-emails', clauses: [{ contextKind: 'user', attribute: 'email', op: 'endsWith', values: ['@example.com'] }], variation: 0 }],
  });

  await api(`/flags/${project}`, { key: 'checkout-theme', name: 'Checkout theme', kind: 'string', variations: [{ value: 'classic' }, { value: 'modern' }],
    clientSideAvailability: { usingEnvironmentId: true, usingMobileKey: true } });
  await put('checkout-theme', {
    on: true, prerequisites: [], rules: [], offVariation: 0,
    targets: [{ contextKind: 'user', values: ['user-0'], variation: 1 }, { contextKind: 'organization', values: ['org-9'], variation: 1 }],
    fallthrough: { rollout: { variations: [{ variation: 0, weight: 50000 }, { variation: 1, weight: 50000 }], bucketBy: 'key' } },
  });

  await api(`/flags/${project}`, { key: 'max-uploads', name: 'Max uploads', kind: 'number', variations: [{ value: 5 }, { value: 50 }],
    clientSideAvailability: { usingEnvironmentId: false, usingMobileKey: true } });
  await put('max-uploads', {
    on: true, prerequisites: [], targets: [], offVariation: 0, fallthrough: { variation: 0 },
    rules: [{ id: 'rule-beta', clauses: [{ contextKind: 'user', attribute: 'segmentMatch', op: 'segmentMatch', values: ['beta-users'] }], variation: 1 }],
  });

  await api(`/flags/${project}`, { key: 'banner-config', name: 'Banner config', kind: 'json',
    variations: [{ value: { show: false } }, { value: { show: true, text: 'New checkout' } }],
    clientSideAvailability: { usingEnvironmentId: true, usingMobileKey: true } });
  await put('banner-config', {
    on: true, targets: [], rules: [], offVariation: 0, fallthrough: { variation: 1 },
    prerequisites: [{ key: 'checkout-theme', variation: 1 }],
  });

  const out = {
    base: BASE, project, env, cookie,
    sdkKey: created.sdkKeys[env], mobileKey: envInfo.mobileKey, clientSideId: envInfo.clientSideId,
  };
  writeFileSync(new URL('./.state.json', import.meta.url), JSON.stringify(out, null, 2));
  return out;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const s = await setup();
  console.log(`Contract project ${s.project} ready; keys written to tests/contract/.state.json`);
}
