// Contract test for webhooks, audit log subscriptions (Slack, Microsoft Teams, Mattermost,
// Datadog), flag triggers and data export (http, Segment, mParticle, Azure Event Hubs), with
// local receivers standing in for every outside service.
import { createServer } from 'node:http';
import { createHmac } from 'node:crypto';
import { init } from '@launchdarkly/node-server-sdk';
import { api, baseConfig, call, checker, flagOn, newProject, quiet, S, sleep } from '../lib.mjs';

const { check, done } = checker('Integrations');

// ---- a receiver that records every request and can be told to fail ----
const got = [];
const failNext = new Map();
const server = createServer((req, res) => {
  let body = '';
  req.on('data', (d) => { body += d; });
  req.on('end', () => {
    const path = req.url;
    got.push({ path, headers: req.headers, body, json: (() => { try { return JSON.parse(body); } catch { return null; } })(), at: Date.now() });
    const n = failNext.get(path) ?? 0;
    if (n > 0) { failNext.set(path, n - 1); res.writeHead(503); res.end('try later'); return; }
    res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{}');
  });
});
await new Promise((r) => server.listen(8799, '127.0.0.1', r));
const R = 'http://127.0.0.1:8799';
const waitFor = async (pred, ms = 8000) => { const end = Date.now() + ms; while (Date.now() < end) { const hit = got.filter(pred); if (hit.length) return hit; await sleep(150); } return []; };
const clear = () => { got.length = 0; };

const T = await newProject('integ');
const P = T.project;
const proj = await api(`/projects/${P}?expand=environments`);
await api(`/flags/${P}`, { key: 'checkout', name: 'Checkout', kind: 'boolean', tags: ['payments'] });
await api(`/flags/${P}`, { key: 'banner', kind: 'boolean' });
for (const e of ['production', 'test']) for (const f of ['checkout', 'banner']) await flagOn(P, e, f, baseConfig({ on: false }));
const toggle = (env, flag, on, comment) => api(`/flags/${P}/${flag}/environments/${env}/toggle`, { on, comment });

// ---- webhooks ----
const secret = 'whsec-test-0123456789';
let r = await call('/webhooks', { body: { url: `${R}/hook`, name: 'Prod flags', sign: true, secret, on: true,
  statements: [{ effect: 'allow', actions: ['*'], resources: [`proj/${P}:env/production:flag/*`] }] } });
check('webhook is created in LaunchDarkly\'s shape', r.status === 201 && r.data._id && r.data.secret === secret && r.data.on === true && r.data._links?.self, JSON.stringify(r.data));
const hook = r.data;
clear();
await toggle('production', 'checkout', true, 'launch day');
let hits = await waitFor((g) => g.path === '/hook');
const h = hits[0];
check('a production flag change reaches the webhook', !!h, `${got.length} requests`);
check('the webhook body is LaunchDarkly\'s audit log entry', h?.json?.kind === 'flag' && h.json.accesses?.[0]?.action === 'updateOn'
  && h.json.accesses[0].resource === `proj/${P}:env/production:flag/checkout` && h.json.comment === 'launch day' && /turned on the flag/.test(h.json.title ?? ''), h?.body?.slice(0, 300));
check('the body carries the before and after targeting', h?.json?.previousVersion?.on === false && h?.json?.currentVersion?.on === true);
check('the X-LD-Signature header is the HMAC-SHA256 of the body', h?.headers['x-ld-signature'] === createHmac('sha256', secret).update(h?.body ?? '').digest('hex'));
r = await call(`/auditlog/${h?.json?._id}`);
check('the same entry reads back from /api/v2/auditlog/{id}', r.status === 200 && r.data.title === h?.json?.title);

clear();
await toggle('test', 'checkout', true);
await sleep(1500);
check('a change outside the webhook\'s policy is not sent', !got.some((g) => g.path === '/hook'));

r = await call(`/webhooks/${hook._id}`, { method: 'PATCH', body: [{ op: 'replace', path: '/statements', value: [
  { effect: 'allow', actions: ['updateOn'], resources: [`proj/${P}:env/*:flag/*;payments`] }] }, { op: 'replace', path: '/tags', value: ['ops'] }] });
check('webhook policy and tags change with JSON Patch', r.status === 200 && r.data.tags[0] === 'ops' && r.data.statements[0].resources[0].endsWith(';payments'), JSON.stringify(r.data));
clear();
await toggle('test', 'banner', true);
await toggle('test', 'checkout', false);
hits = await waitFor((g) => g.path === '/hook');
await sleep(800);
check('tag-scoped statements pick only the tagged flag', got.filter((g) => g.path === '/hook').length === 1 && hits[0]?.json?.target?.resources?.[0]?.endsWith('flag/checkout'),
  got.filter((g) => g.path === '/hook').map((g) => g.json?.target?.resources?.[0]).join(', '));

// Failed deliveries are retried.
failNext.set('/hook', 1);
clear();
await toggle('production', 'checkout', false);
const first = await waitFor((g) => g.path === '/hook');
const second = await waitFor((g) => g.path === '/hook' && g.at > (first[0]?.at ?? 0), 15000);
check('a failed delivery is retried', first.length >= 1 && second.length >= 1, `${got.filter((g) => g.path === '/hook').length} attempts`);
await sleep(500);
r = await call(`/webhooks/${hook._id}/deliveries`);
const d = r.data?.items?.find((x) => x.attempts === 2);
check('deliveries show the retry and its outcome', d?.status === 'ok' && d.responseCode === 200, JSON.stringify(r.data?.items?.slice(0, 3)));

await call(`/webhooks/${hook._id}`, { method: 'PATCH', body: [{ op: 'replace', path: '/on', value: false }] });
clear();
await toggle('production', 'checkout', true);
await sleep(1500);
check('a webhook that is off sends nothing', !got.some((g) => g.path === '/hook'));
r = await call(`/webhooks/${hook._id}`, { method: 'DELETE' });
check('webhook is deleted', r.status === 204 && (await call(`/webhooks/${hook._id}`)).status === 404);

// ---- audit log subscriptions ----
const only = [{ effect: 'allow', actions: ['*'], resources: [`proj/${P}:env/production:flag/*`] }];
const subs = {};
for (const [key, config] of [['slack', { url: `${R}/slack` }], ['msteams', { url: `${R}/teams` }], ['mattermost', { url: `${R}/mattermost` }], ['datadog', { apiKey: 'dd-key', hostURL: `${R}/dd` }]]) {
  r = await call(`/integrations/${key}`, { body: { name: `${key} alerts`, config, statements: only, on: true, tags: ['ops'] } });
  subs[key] = r.data;
  check(`${key} subscription is created`, r.status === 201 && r.data.kind === key && r.data._id, JSON.stringify(r.data));
}
r = await call('/integrations/pagerduty', { body: { name: 'x', config: {} } });
check('an integration LaunchLightly cannot send to is refused', r.status === 400);
clear();
await toggle('production', 'banner', true, 'turning on the banner');
const [slack] = await waitFor((g) => g.path === '/slack');
const [teams] = await waitFor((g) => g.path === '/teams');
const [mm] = await waitFor((g) => g.path === '/mattermost');
const [dd] = await waitFor((g) => g.path === '/dd/api/v1/events');
check('Slack gets a message with text and blocks', /turned on the flag banner in Production/.test(slack?.json?.text ?? '') && slack.json.blocks?.[0]?.text?.type === 'mrkdwn', slack?.body);
check('Microsoft Teams gets an adaptive card', teams?.json?.attachments?.[0]?.contentType === 'application/vnd.microsoft.card.adaptive' && /banner/.test(teams.json.attachments[0].content.body[0].text), teams?.body?.slice(0, 200));
check('Mattermost gets a message', /banner/.test(mm?.json?.text ?? '') && /turning on the banner/.test(mm.json.text));
check('Datadog gets an event with its API key', dd?.headers['dd-api-key'] === 'dd-key' && dd.json.tags.includes(`project:${P}`) && dd.json.tags.includes('environment:production'), dd?.body);
await sleep(500);
r = await call(`/integrations/slack/${subs.slack._id}`);
check('a subscription reports its delivery status', r.data?._status?.successCount >= 1, JSON.stringify(r.data?._status));
r = await call(`/integrations/slack/${subs.slack._id}`, { method: 'PATCH', body: [{ op: 'replace', path: '/on', value: false }] });
check('a subscription can be turned off with JSON Patch', r.status === 200 && r.data.on === false);
for (const [key, s] of Object.entries(subs)) await call(`/integrations/${key}/${s._id}`, { method: 'DELETE' });

// ---- flag triggers ----
const tpath = `/flags/${P}/checkout/triggers/production`;
await toggle('production', 'checkout', false);
r = await call(tpath, { body: { integrationKey: 'generic-trigger', instructions: [{ kind: 'turnFlagOn' }], comment: 'from monitoring' } });
const trig = r.data;
check('a trigger is created with its secret URL', r.status === 201 && trig.enabled === true && /\/webhook\/triggers\/[^/]+\/[0-9a-f]{48}$/.test(trig.triggerURL ?? ''), JSON.stringify(r.data));
r = await call(`${tpath}/${trig._id}`);
check('the URL is shown only when the trigger is created', r.status === 200 && !r.data.triggerURL);
const prodKey = (await api(`/projects/${P}/environments/production`)).apiKey;
const sdk = init(prodKey, { baseUri: S.base, streamUri: S.base, eventsUri: S.base, logger: quiet, sendEvents: false });
await sdk.waitForInitialization({ timeout: 10 });
const ctx = { kind: 'user', key: 'u1' };
check('the flag starts off', (await sdk.variation('checkout', ctx, null)) === false);
let res = await fetch(trig.triggerURL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ alert: 'error rate normal' }) });
check('calling the trigger URL turns the flag on', res.status === 200);
await sleep(700);
check('connected SDKs see the change', (await sdk.variation('checkout', ctx, null)) === true);
r = await call(`${tpath}/${trig._id}`);
check('the trigger counts the call and keeps the body', r.data._triggerCount === 1 && r.data._recentTriggerBodies?.[0]?.payload?.alert === 'error rate normal', JSON.stringify(r.data));
res = await fetch(trig.triggerURL.replace(/[0-9a-f]{4}$/, '0000'), { method: 'POST' });
check('a wrong secret is refused', res.status === 404);
r = await call(`${tpath}/${trig._id}`, { method: 'PATCH', body: { instructions: [{ kind: 'replaceTriggerActionInstructions', value: [{ kind: 'turnFlagOff' }] }, { kind: 'disableTrigger' }] } });
check('a trigger can be turned off and given a new action', r.status === 200 && r.data.enabled === false && r.data.instructions[0].kind === 'turnFlagOff');
res = await fetch(trig.triggerURL, { method: 'POST' });
check('a trigger that is off does nothing', res.status === 403 && (await sdk.variation('checkout', ctx, null)) === true);
r = await call(`${tpath}/${trig._id}`, { method: 'PATCH', body: { instructions: [{ kind: 'enableTrigger' }, { kind: 'cycleTriggerUrl' }] } });
const newUrl = r.data.triggerURL;
check('cycling gives a new URL', r.status === 200 && newUrl && newUrl !== trig.triggerURL);
check('the old URL stops working', (await fetch(trig.triggerURL, { method: 'POST' })).status === 404);
res = await fetch(newUrl, { method: 'POST' });
await sleep(700);
check('the new URL runs the new action', res.status === 200 && (await sdk.variation('checkout', ctx, null)) === false);
const audit = await api(`/auditlog?project=${P}&kind=flag&key=checkout&limit=1`);
check('the change is in the audit log as the trigger', /Flag trigger/.test(audit.items[0]?.actor?.name ?? ''), JSON.stringify(audit.items[0]?.actor));
r = await call(`${tpath}/${trig._id}`, { method: 'DELETE' });
check('a trigger is deleted', r.status === 204 && (await fetch(newUrl, { method: 'POST' })).status === 404);
r = await call(tpath, { body: { integrationKey: 'generic-trigger', instructions: [{ kind: 'updateRules' }] } });
check('a trigger only takes turnFlagOn or turnFlagOff', r.status === 400);
await sdk.close();

// ---- data export ----
const dpath = `/destinations/${P}/test`;
const dests = {};
for (const [kind, config] of [
  ['http', { url: `${R}/export`, secret: 'export-secret' }],
  ['segment', { writeKey: 'seg-write-key', userIDContextKind: 'user', endpoint: `${R}/segment` }],
  ['mparticle', { apiKey: 'mp-key', secret: 'mp-secret', environment: 'development', userIdentities: JSON.stringify([{ ldContextKind: 'user', mparticleUserIdentity: 'customer_id' }]), endpoint: `${R}/mparticle` }],
  ['azure-event-hubs', { namespace: 'flagns', name: 'events', policyName: 'send', policyKey: 'azure-policy-key', endpoint: `${R}/azure` }],
]) {
  r = await call(dpath, { body: { kind, name: `${kind} export`, config, on: true } });
  dests[kind] = r.data;
  check(`${kind} destination is created`, r.status === 201 && r.data._id && r.data.on === true, JSON.stringify(r.data));
}
check('secrets are hidden when read back', dests.segment.config.writeKey === '****-key' && dests.mparticle.config.secret.startsWith('****'));
r = await call(dpath, { body: { kind: 'kinesis', config: { region: 'us-east-1', roleArn: 'x', streamName: 'y' } } });
check('a destination that needs LaunchDarkly\'s cloud account is refused clearly', r.status === 400 && /kinesis/.test(r.data.message));

clear();
const ev = init(T.sdkKey, { baseUri: S.base, streamUri: S.base, eventsUri: S.base, logger: quiet, flushInterval: 0.5 });
await ev.waitForInitialization({ timeout: 10 });
const user = { kind: 'user', key: 'exporter-1', name: 'Ada' };
await ev.identify(user);
await ev.variation('checkout', user, false);
ev.track('purchase', user, { plan: 'pro' }, 49.5);
await ev.flush();
await ev.close();
const [exp] = await waitFor((g) => g.path === '/export');
const [seg] = await waitFor((g) => g.path === '/segment/v1/batch');
const [mp] = await waitFor((g) => g.path === '/mparticle/v2/bulkevents');
const [az] = await waitFor((g) => g.path.startsWith('/azure/events/messages'));
check('http export gets the raw events with project and environment', exp?.json?.project === P && exp.json.environment === 'test'
  && exp.json.events.some((e) => e.kind === 'custom' && e.key === 'purchase' && e.metricValue === 49.5), exp?.body?.slice(0, 300));
check('http export is signed', exp?.headers['x-launchlightly-signature'] === createHmac('sha256', 'export-secret').update(exp?.body ?? '').digest('hex'));
const segBatch = seg?.json?.batch ?? [];
check('Segment gets track and identify calls with Basic auth', seg?.headers.authorization === `Basic ${Buffer.from('seg-write-key:').toString('base64')}`
  && segBatch.some((m) => m.type === 'track' && m.event === 'purchase' && m.userId === 'exporter-1' && m.properties.plan === 'pro' && m.properties.metricValue === 49.5)
  && segBatch.some((m) => m.type === 'identify' && m.traits?.name === 'Ada'), seg?.body?.slice(0, 400));
check('mParticle gets custom events for the mapped identity', mp?.headers.authorization === `Basic ${Buffer.from('mp-key:mp-secret').toString('base64')}`
  && mp.json[0]?.environment === 'development' && mp.json[0]?.user_identities?.customer_id === 'exporter-1'
  && mp.json[0].events.some((e) => e.data.event_name === 'purchase'), mp?.body?.slice(0, 300));
const sas = az?.headers.authorization ?? '';
const m = /^SharedAccessSignature sr=([^&]+)&sig=([^&]+)&se=(\d+)&skn=send$/.exec(sas);
const expected = m && createHmac('sha256', 'azure-policy-key').update(`${m[1]}\n${m[3]}`).digest('base64');
check('Azure Event Hubs gets a batch with a valid SAS token', !!m && decodeURIComponent(m[2]) === expected && decodeURIComponent(m[1]) === 'https://flagns.servicebus.windows.net/events'
  && az.headers['content-type'] === 'application/vnd.microsoft.servicebus.json' && JSON.parse(az.json[0].Body).environmentKey === 'test', sas);
await sleep(500);
r = await call(`${dpath}/${dests.segment._id}`);
check('destinations count what they sent', r.data._status.sentCount >= 2, JSON.stringify(r.data._status));
r = await call(`${dpath}/${dests.http._id}`, { method: 'PATCH', body: [{ op: 'replace', path: '/on', value: false }] });
check('a destination can be turned off', r.status === 200 && r.data.on === false && r.data.version === 2);
r = await call(`${dpath}/${dests.segment._id}`, { method: 'PATCH', body: [{ op: 'replace', path: '/config', value: { ...dests.segment.config, userIDContextKind: 'account' } }] });
check('an obfuscated secret sent back keeps the stored one', r.status === 200 && r.data.config.writeKey === '****-key' && r.data.config.userIDContextKind === 'account');
clear();
const ev2 = init(T.sdkKey, { baseUri: S.base, streamUri: S.base, eventsUri: S.base, logger: quiet });
await ev2.waitForInitialization({ timeout: 10 });
ev2.track('second', user);
await ev2.flush();
await ev2.close();
await waitFor((g) => g.path === '/mparticle/v2/bulkevents');
await sleep(800);
check('a destination that is off receives nothing', !got.some((g) => g.path === '/export'));
const segAuth = got.filter((g) => g.path === '/segment/v1/batch');
check('Segment still uses the original write key', segAuth.every((g) => g.headers.authorization === `Basic ${Buffer.from('seg-write-key:').toString('base64')}`));
for (const d of Object.values(dests)) await call(`${dpath}/${d._id}`, { method: 'DELETE' });
r = await call(dpath);
check('destinations are deleted', r.data.items.length === 0);

server.close();
done();
