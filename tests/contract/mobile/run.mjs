// Contract test with LaunchDarkly's real React Native SDK (the same client code that runs
// on Android and iOS phones), run under Node: react-native is stubbed (stubs/), and the
// SDK's own XHR-based EventSource streams through a fetch-backed XMLHttpRequest (xhr.mjs).
// Covers the mobile key endpoints: /meval streams (GET and REPORT), /msdk/evalx polling,
// identify, live updates and /mobile event posts.
// Setup: npm install --prefix tests/contract/mobile && npm run test:mobile
import { api, baseConfig, call, checker, flagOn, newProject, quiet, S, sleep } from '../lib.mjs';

const { ReactNativeLDClient, AutoEnvAttributes } = await import('@launchdarkly/react-native-client-sdk');
const { check, done } = checker('React Native SDK');

const T = await newProject('mobile');
const P = T.project, E = T.env;
const mk = (key, kind, variations, mobile = true) => api(`/flags/${P}`, { key, name: key, kind, variations,
  clientSideAvailability: { usingEnvironmentId: false, usingMobileKey: mobile } });
await mk('dark-mode', 'boolean');
await mk('home-layout', 'string', [{ value: 'grid' }, { value: 'list' }]);
await mk('server-only', 'boolean', undefined, false);
await flagOn(P, E, 'dark-mode', baseConfig({ rules: [{ id: 'pro', clauses: [{ contextKind: 'user', attribute: 'plan', op: 'in', values: ['pro'] }], variation: 0 }], fallthrough: { variation: 1 } }));
await flagOn(P, E, 'home-layout', baseConfig({ targets: [{ contextKind: 'device', values: ['pixel-9'], variation: 1 }] }));
await flagOn(P, E, 'server-only', baseConfig());

const options = (extra = {}) => ({ baseUri: S.base, streamUri: S.base, eventsUri: S.base, logger: quiet, flushInterval: 1, ...extra });
const userFree = { kind: 'user', key: 'phone-user-1', plan: 'free' };
const multi = { kind: 'multi', user: { key: 'phone-user-2', plan: 'pro' }, device: { key: 'pixel-9' } };

async function start(extra, context) {
  const client = new ReactNativeLDClient(T.mobileKey, AutoEnvAttributes.Disabled, options(extra));
  const res = await client.identify(context, { timeout: 10 });
  return { client, res };
}

// Streaming (the default), GET /meval/{context}
{
  const { client } = await start({}, userFree);
  check('streaming client gets values', client.variation('dark-mode', null) === false && client.variation('home-layout', null) === 'grid');
  check('flags not available to mobile are hidden', client.variation('server-only', 'default') === 'default' && !('server-only' in client.allFlags()));
  let changed = null;
  client.on('change', (_ctx, keys) => { changed = keys; });
  await api(`/flags/${P}/home-layout/environments/${E}/toggle`, { on: false });
  for (let i = 0; i < 40 && !changed; i++) await sleep(100);
  check('a toggle reaches the phone over the stream', Array.isArray(changed) && changed.includes('home-layout') && client.variation('home-layout', null) === 'list');
  await api(`/flags/${P}/home-layout/environments/${E}/toggle`, { on: true });
  await sleep(600);
  await client.identify(multi, { timeout: 10 });
  check('identify with a multi-kind context re-evaluates', client.variation('dark-mode', null) === true && client.variation('home-layout', null) === 'list');
  const detail = client.variationDetail('dark-mode', null);
  check('reasons are not sent unless asked', detail.reason === null || detail.reason === undefined);
  client.track('phone-checkout', { items: 2 }, 19.5);
  await client.flush();
  await sleep(800);
  const insights = await call(`/insights/${P}/${E}/flags`);
  const custom = await call(`/insights/${P}/${E}/events`);
  check('evaluation summaries arrive from the phone', JSON.stringify(insights.data ?? '').includes('dark-mode'), JSON.stringify(insights.data).slice(0, 200));
  check('custom events arrive from the phone', custom.status === 200 && JSON.stringify(custom.data).includes('phone-checkout'), `status ${custom.status}`);
  await client.close();
}

// REPORT /meval with the context in the body, and reasons.
{
  const { client } = await start({ useReport: true, withReasons: true }, multi);
  check('REPORT streaming works', client.variation('home-layout', null) === 'list');
  const d = client.variationDetail('home-layout', null);
  check('reasons come through', d.reason?.kind === 'TARGET_MATCH', JSON.stringify(d.reason));
  await client.close();
}

// Polling mode: /msdk/evalx/contexts/{context}
{
  const { client } = await start({ initialConnectionMode: 'polling' }, userFree);
  check('polling client gets values', client.variation('dark-mode', null) === false && client.variation('home-layout', null) === 'grid');
  await client.close();
}

// A wrong mobile key fails to initialise and serves defaults.
{
  const client = new ReactNativeLDClient('mob-00000000-0000-0000-0000-000000000000', AutoEnvAttributes.Disabled, options());
  let failed = false;
  try { await client.identify(userFree, { timeout: 5 }); } catch { failed = true; }
  check('a wrong mobile key is refused', failed && client.variation('dark-mode', 'fallback') === 'fallback');
  await client.close();
}

done();
