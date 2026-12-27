// Contract test for client-side and mobile endpoints:
// - LaunchDarkly's official Node.js client-side SDK (client-side ID, /sdk/evalx/{env} and /eval streams)
// - the mobile endpoints (/msdk/evalx, /meval) at the protocol level, as the mobile SDKs call them
// - secure mode hashes
// Run `npm run test:setup` first.
import { readFileSync } from 'node:fs';
import { createHmac } from 'node:crypto';
import * as LDClient from 'launchdarkly-node-client-sdk';

const S = JSON.parse(readFileSync(new URL('../.state.json', import.meta.url), 'utf8'));
const results = [];
const check = (name, ok, detail = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`); };
const api = (path, body, method = 'POST') => fetch(`${S.base}/api/v2${path}`, {
  method, headers: { 'Content-Type': 'application/json', Cookie: S.cookie }, body: JSON.stringify(body),
}).then(async (r) => { if (!r.ok) throw new Error(`${path}: ${r.status} ${await r.text()}`); return r.json(); });
const toggle = (flag, on) => api(`/flags/${S.project}/${flag}/environments/${S.env}/toggle`, { on });
const b64url = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Minimal SSE reader: calls onEvent(name, data) for each event until stop() is called. */
function sse(url, headers, onEvent) {
  const ac = new AbortController();
  (async () => {
    try {
      const res = await fetch(url, { headers, signal: ac.signal });
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, i); buf = buf.slice(i + 2);
          const ev = /^event: (.*)$/m.exec(block)?.[1];
          const data = /^data: (.*)$/m.exec(block)?.[1];
          if (ev) onEvent(ev, data ? JSON.parse(data) : null);
        }
      }
    } catch { /* aborted */ }
  })();
  return () => ac.abort();
}

await toggle('spike-flag', false);
const ctx = { kind: 'user', key: 'user-42', email: 'kim@test.dev' };

// ---- Node.js client-side SDK ----
const client = LDClient.initialize(S.clientSideId, ctx, {
  baseUrl: S.base, streamUrl: S.base, eventsUrl: S.base, streaming: true, logger: LDClient.basicLogger({ level: 'none' }),
});
try {
  await client.waitForInitialization(10);
  check('client-side SDK initializes', true);
  check('client-side flag is visible', client.variation('spike-flag', 'x') === false);
  check('mobile-only flag is hidden from client-side', client.variation('max-uploads', 'hidden') === 'hidden');
  check('rollout value is served', ['classic', 'modern'].includes(client.variation('checkout-theme', 'x')));

  const changed = new Promise((resolve) => client.on('change:spike-flag', (v) => resolve(v)));
  const t0 = Date.now();
  await toggle('spike-flag', true);
  const v = await Promise.race([changed, sleep(5000).then(() => 'timeout')]);
  check('dashboard change reaches the client-side SDK live', v === true, v === 'timeout' ? 'no change in 5 s' : `${Date.now() - t0} ms`);

  await client.identify({ kind: 'user', key: 'user-0' });
  check('identify re-evaluates for the new context', client.variation('checkout-theme', 'x') === 'modern');
  await client.flush();
  check('client-side events accepted', true);
} catch (e) {
  check('client-side SDK', false, String(e));
} finally {
  await client.close();
}

// ---- mobile endpoints ----
const mob = { Authorization: S.mobileKey };
const polled = await (await fetch(`${S.base}/msdk/evalx/contexts/${b64url(ctx)}?withReasons=true`, { headers: mob })).json();
check('mobile polling returns evaluated flags', polled['max-uploads']?.value === 5 && polled['spike-flag']?.value === true);
check('mobile polling includes reasons', polled['spike-flag']?.reason?.kind === 'FALLTHROUGH');
const report = await (await fetch(`${S.base}/msdk/evalx/context`, { method: 'REPORT', headers: { ...mob, 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'user', key: 'user-1' }) })).json();
check('mobile REPORT evaluates the posted context', report['max-uploads']?.value === 50);
check('wrong mobile key is refused', (await fetch(`${S.base}/msdk/evalx/contexts/${b64url(ctx)}`, { headers: { Authorization: 'mob-nope' } })).status === 401);

const events = [];
const stop = sse(`${S.base}/meval/${b64url(ctx)}`, mob, (e, d) => events.push([e, d]));
await sleep(500);
check('mobile stream starts with put', events[0]?.[0] === 'put' && events[0][1]['spike-flag']?.value === true);
await toggle('spike-flag', false);
await sleep(800);
const patch = events.find(([e, d]) => e === 'patch' && d.key === 'spike-flag');
check('mobile stream sends a patch for the changed flag only', patch?.[1].value === false && events.filter(([e]) => e === 'patch').length === 1);

// A segment change moves a context in or out without touching the flag itself.
await api(`/segments/${S.project}/${S.env}/beta-users`, { name: 'Beta users', included: ['user-1', 'user-2', 'user-42'], excluded: ['user-3'] }, 'PUT');
await sleep(800);
const segPatch = events.find(([e, d]) => e === 'patch' && d.key === 'max-uploads');
check('segment change re-evaluates the open stream', segPatch?.[1].value === 50);
stop();

// ---- secure mode ----
await api(`/projects/${S.project}/environments/${S.env}`, { secureMode: true }, 'PATCH');
await sleep(16000); // secure-mode settings are cached for 15 s per isolate
const url = `${S.base}/sdk/evalx/${S.clientSideId}/contexts/${b64url(ctx)}`;
check('secure mode refuses a request without a hash', (await fetch(url)).status === 400);
const h = createHmac('sha256', S.sdkKey).update('user-42').digest('hex');
check('secure mode accepts the right hash', (await fetch(`${url}?h=${h}`)).status === 200);
check('secure mode refuses a wrong hash', (await fetch(`${url}?h=${'0'.repeat(64)}`)).status === 400);
const orgCtx = { kind: 'organization', key: 'org-9' };
const orgHash = createHmac('sha256', S.sdkKey).update('organization:org-9').digest('hex');
check('secure mode hashes non-user contexts by kind and key', (await fetch(`${S.base}/sdk/evalx/${S.clientSideId}/contexts/${b64url(orgCtx)}?h=${orgHash}`)).status === 200);
await api(`/projects/${S.project}/environments/${S.env}`, { secureMode: false }, 'PATCH');

// ---- CORS ----
const pre = await fetch(`${S.base}/sdk/evalx/${S.clientSideId}/contexts`, { method: 'OPTIONS', headers: { Origin: 'https://app.example', 'Access-Control-Request-Method': 'REPORT' } });
check('CORS preflight allows the browser origin', pre.status === 204 && pre.headers.get('access-control-allow-origin') === 'https://app.example');
check('goals endpoint answers', (await (await fetch(`${S.base}/sdk/goals/${S.clientSideId}`)).json()).length === 0);

const failed = results.filter((ok) => !ok).length;
console.log(`\nClient and mobile: ${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
