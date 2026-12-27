// Contract test for metrics and experiments: the official Node.js server SDK evaluates an
// experiment flag and tracks conversions with known rates, the browser goal endpoint and
// page view / click events are checked, and results are read back from the API.
import { init } from '@launchdarkly/node-server-sdk';
import { api, baseConfig, call, checker, flagOn, newProject, quiet, S, sleep } from '../lib.mjs';

const { check, done } = checker('Experiments');
const T = await newProject('exp');
const P = T.project, E = T.env;
const X = `/projects/${P}/environments/${E}/experiments`;

await api(`/flags/${P}`, { key: 'checkout-button', kind: 'string', variations: [{ value: 'blue' }, { value: 'green' }],
  clientSideAvailability: { usingEnvironmentId: true, usingMobileKey: true } });
await flagOn(P, E, 'checkout-button', baseConfig({ fallthrough: { variation: 0 } }));

await api(`/metrics/${P}`, { key: 'purchase', name: 'Purchase', kind: 'custom', eventKey: 'purchased' });
await api(`/metrics/${P}`, { key: 'revenue', name: 'Revenue', kind: 'custom', eventKey: 'purchased', isNumeric: true, unit: 'USD' });
await api(`/metrics/${P}`, { key: 'signup-page', name: 'Saw signup page', kind: 'pageview', urls: [{ kind: 'exact', url: 'https://shop.example/signup' }] });
await api(`/metrics/${P}`, { key: 'cta-click', name: 'Clicked CTA', kind: 'click', selector: '.cta', urls: [{ kind: 'substring', substring: 'shop.example' }] });
check('metrics are listed', (await call(`/metrics/${P}`)).data.totalCount === 4);
check('a click metric without a selector is refused', (await call(`/metrics/${P}`, { body: { key: 'bad', kind: 'click', urls: [{ kind: 'exact', url: 'x' }] } })).status === 400);

const design = {
  key: 'button-color', name: 'Button color', hypothesis: 'Green sells more', flagKey: 'checkout-button', ruleId: 'fallthrough',
  treatments: [{ name: 'Blue', variation: 0, allocationPercent: 50, baseline: true }, { name: 'Green', variation: 1, allocationPercent: 50 }],
  primaryMetric: 'purchase', metrics: ['purchase', 'revenue', 'signup-page', 'cta-click'],
};
check('two baselines are refused', (await call(X, { body: { ...design, treatments: design.treatments.map((t) => ({ ...t, baseline: true })) } })).status === 400);
check('more than 100% is refused', (await call(X, { body: { ...design, treatments: design.treatments.map((t) => ({ ...t, allocationPercent: 60 })) } })).status === 400);
let r = await call(X, { body: design });
check('experiment is created', r.status === 201 && r.data.status === 'not_started', JSON.stringify(r.data));
r = await call(`${X}/button-color/start`, { body: { comment: 'go' } });
check('experiment starts', r.status === 200 && r.data.status === 'running' && r.data.iteration === 1, JSON.stringify(r.data));
const flag = (await call(`/flags/${P}/checkout-button`)).data;
check('the rule becomes an experiment rollout', flag.environments[E].fallthrough.rollout?.kind === 'experiment');
check('a second start is refused', (await call(`${X}/button-color/start`, { body: {} })).status === 400);

const client = init(T.sdkKey, { baseUri: S.base, streamUri: S.base, eventsUri: S.base, logger: quiet, flushInterval: 1, capacity: 100000 });
await client.waitForInitialization({ timeout: 15 });
await sleep(300);
const N = 600;
const assigned = {};
let blue = 0, green = 0;
for (let i = 0; i < N; i++) {
  const ctx = { kind: 'user', key: `shopper-${i}` };
  const v = await client.variation('checkout-button', ctx, null);
  assigned[ctx.key] = v;
  if (v === 'green') green++; else blue++;
  // Green converts 30% of the time, blue 10%, with a fixed pattern.
  const converts = v === 'green' ? i % 10 < 3 : i % 10 < 1;
  if (converts) client.track('purchased', ctx, { items: 1 }, v === 'green' ? 40 : 30);
}
check('allocation splits traffic roughly in half', blue > N * 0.4 && green > N * 0.4, `${blue} blue, ${green} green`);
check('assignment is sticky', (await client.variation('checkout-button', { kind: 'user', key: 'shopper-7' }, null)) === assigned['shopper-7']);
client.track('purchased', { kind: 'user', key: 'never-exposed' }, null, 99);
await client.flush();

// Client-side SDKs must be told to send feature events with reasons for experiment flags.
const b64 = Buffer.from(JSON.stringify({ kind: 'user', key: 'shopper-5' })).toString('base64url');
const ev = await fetch(`${S.base}/sdk/evalx/${T.clientSideId}/contexts/${b64}?withReasons=true`).then((x) => x.json());
check('client-side evaluation flags the experiment', ev['checkout-button']?.trackReason === true && ev['checkout-button']?.reason?.inExperiment === true, JSON.stringify(ev['checkout-button']));

// Browser goals and events.
const goals = await fetch(`${S.base}/sdk/goals/${T.clientSideId}`).then((x) => x.json());
check('browser goals list page view and click metrics', goals.length === 2 && goals.some((g) => g.kind === 'click' && g.selector === '.cta')
  && goals.some((g) => g.kind === 'pageview' && g.urls[0].url === 'https://shop.example/signup'), JSON.stringify(goals));
const now = Date.now();
const browserEvents = [
  ...Array.from({ length: 20 }, (_, i) => ({ kind: 'pageview', key: 'signup-page', url: 'https://shop.example/signup', creationDate: now, contextKeys: { user: `shopper-${i}` } })),
  { kind: 'click', key: 'cta-click', url: 'https://shop.example/', selector: '.cta', creationDate: now, contextKeys: { user: 'shopper-1' } },
];
await fetch(`${S.base}/events/bulk/${T.clientSideId}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(browserEvents) });
await sleep(1500);

r = await call(`${X}/button-color/results`);
const arms = Object.fromEntries((r.data?.treatments ?? []).map((t) => [t.name, t]));
check('exposures are counted per treatment', arms.Blue?.exposures === blue && arms.Green?.exposures === green, JSON.stringify(r.data).slice(0, 400));
const expectGreen = Object.entries(assigned).filter(([k, v]) => v === 'green' && Number(k.split('-')[1]) % 10 < 3).length;
const expectBlue = Object.entries(assigned).filter(([k, v]) => v === 'blue' && Number(k.split('-')[1]) % 10 < 1).length;
check('conversions match what was tracked', arms.Green?.conversions === expectGreen && arms.Blue?.conversions === expectBlue, `${arms.Green?.conversions}/${expectGreen}, ${arms.Blue?.conversions}/${expectBlue}`);
check('green is very likely best', arms.Green?.probabilityToBeBest > 0.95 && arms.Green?.probabilityToBeatBaseline > 0.95, String(arms.Green?.probabilityToBeBest));
check('relative difference has an interval', arms.Green?.relativeDifference?.lower > 0 && arms.Green.relativeDifference.upper > arms.Green.relativeDifference.lower);
r = await call(`${X}/button-color/results?metric=revenue`);
const rev = Object.fromEntries(r.data.treatments.map((t) => [t.name, t]));
check('numeric metric reports the mean', Math.abs(rev.Green.mean - 40) < 1e-9 && Math.abs(rev.Blue.mean - 30) < 1e-9, JSON.stringify(rev.Green));
r = await call(`${X}/button-color/results?metric=signup-page`);
const pv = r.data.treatments.reduce((s, t) => s + t.conversions, 0);
check('page view events convert', pv === 20, String(pv));
r = await call(`${X}/button-color/results?metric=cta-click`);
check('click events convert', r.data.treatments.reduce((s, t) => s + t.conversions, 0) === 1);
const insights = await call(`/insights/${P}/${E}/events`);
check('custom and page view events also show in insights', JSON.stringify(insights.data).includes('purchased') && JSON.stringify(insights.data).includes('signup-page'));

r = await call(`${X}/button-color`, { method: 'PATCH', body: { treatments: design.treatments.map((t) => ({ ...t, allocationPercent: 40 })) } });
check('design cannot change while running', r.status === 400);
r = await call(`${X}/button-color/stop`, { body: { winnerVariation: 1 } });
check('stopping ships the winner', r.status === 200 && r.data.status === 'stopped' && r.data.winnerVariation === 1);
await sleep(400);
check('every context gets the winner', (await client.variation('checkout-button', { kind: 'user', key: 'shopper-3' }, null)) === 'green'
  && (await client.variation('checkout-button', { kind: 'user', key: 'new-person' }, null)) === 'green');
r = await call(`${X}/button-color/start`, { body: {} });
check('a restart is a new iteration', r.data.iteration === 2);
r = await call(`${X}/button-color/results`);
check('the new iteration starts empty', r.data.treatments.every((t) => t.exposures === 0));
r = await call(`${X}/button-color/stop`, { body: {} });
const after = (await call(`/flags/${P}/checkout-button`)).data.environments[E].fallthrough;
check('stopping without a winner restores the rule', after.variation === 1 && !after.rollout, JSON.stringify(after));
const audit = await call(`/auditlog?project=${P}&key=checkout-button`);
check('experiment changes are audited', audit.data.items.some((a) => a.action === 'start-experiment') && audit.data.items.some((a) => a.action === 'stop-experiment'));

client.close();
done();
