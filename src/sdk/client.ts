import type { Context, Hono, MiddlewareHandler } from 'hono';
import type { Env } from '../env';
import type { HubMessage, Payload } from '../hub';
import { canonicalKey, evaluateAll, EvaluatedFlag, isValidContext } from '../evaluate';
import { hmac, timingSafeEqual, unseal } from '../crypto';
import { decodeContext, readJsonBody } from './context';
import { lookupClientSideId, lookupSecretKey } from './keys';
import { hubFor, sseFromHub } from './stream';
import { acceptEvents } from './events';
import { runningExperiments } from '../api/experiments';

// Endpoints for client-side (browser, client-side ID in the path) and mobile (mobile key)
// SDKs. These SDKs never see flag rules: the server evaluates for their context and sends
// results, and re-evaluates on every change while a stream is open.

type C = Context<{ Bindings: Env }>;
type Kind = 'client' | 'mobile';

// ---- CORS for browser SDKs ----
export const cors: MiddlewareHandler<{ Bindings: Env }> = async (c, next) => {
  const origin = c.req.header('Origin') ?? '*';
  const headers: Record<string, string> = {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, REPORT, POST, OPTIONS',
    'Access-Control-Allow-Headers': c.req.header('Access-Control-Request-Headers') ?? 'Content-Type, X-LaunchDarkly-User-Agent, X-LaunchDarkly-Payload-ID, X-LaunchDarkly-Wrapper, X-LaunchDarkly-Event-Schema',
    'Access-Control-Max-Age': '300',
    Vary: 'Origin',
  };
  // Chrome asks before a public page calls a server on a private network (e.g. self-hosted on a LAN).
  if (c.req.header('Access-Control-Request-Private-Network') === 'true') headers['Access-Control-Allow-Private-Network'] = 'true';
  if (c.req.method === 'OPTIONS') return c.body(null, 204, headers);
  await next();
  for (const [k, v] of Object.entries(headers)) c.res.headers.set(k, v);
};

// ---- secure mode ----
const secureMemo = new Map<string, { on: boolean; secrets: string[]; until: number }>();

async function secureSettings(env: Env, envId: string) {
  const hit = secureMemo.get(envId);
  if (hit && hit.until > Date.now()) return hit;
  const [envRow, keys] = await env.DB.batch([
    env.DB.prepare('SELECT secure_mode FROM environments WHERE id = ?').bind(envId),
    env.DB.prepare("SELECT secret_enc FROM sdk_keys WHERE env_id = ? AND kind = 'sdk' AND (expires_at IS NULL OR expires_at > ?)").bind(envId, Date.now()),
  ]);
  const secrets: string[] = [];
  for (const k of keys.results as any[]) {
    const s = k.secret_enc ? await unseal(env.SESSION_SECRET, k.secret_enc) : null;
    if (s) secrets.push(s);
  }
  const v = { on: !!(envRow.results[0] as any)?.secure_mode, secrets, until: Date.now() + 15_000 };
  secureMemo.set(envId, v);
  return v;
}

/** In secure mode a browser SDK must send h = HMAC-SHA256(SDK key, canonical context key). */
async function secureModeOk(c: C, envId: string, context: Record<string, unknown>): Promise<boolean> {
  const s = await secureSettings(c.env, envId);
  if (!s.on) return true;
  const h = c.req.query('h') ?? '';
  const key = canonicalKey(context);
  if (!h || !key) return false;
  for (const secret of s.secrets) if (timingSafeEqual(await hmac(secret, key), h.toLowerCase())) return true;
  return false;
}

// ---- shared ----
async function envFor(c: C, kind: Kind): Promise<string | Response> {
  if (kind === 'mobile') {
    const info = await lookupSecretKey(c.env, c.req.header('Authorization') ?? null, 'mobile');
    return info ? info.envId : c.text('Invalid mobile key', 401);
  }
  const info = await lookupClientSideId(c.env, c.req.param('envId') ?? '');
  return info ? info.envId : c.text('Unknown environment', 404);
}

async function contextFrom(c: C): Promise<Record<string, unknown> | null> {
  const ctx = c.req.method === 'REPORT' ? await readJsonBody(c.req.raw) : decodeContext(c.req.param('ctx') ?? '');
  return ctx && isValidContext(ctx) ? ctx : null;
}

function applyMessage(p: Payload, msg: HubMessage): Payload {
  const d = msg.data as any;
  if (msg.event === 'put') return structuredClone(d.data);
  const [, kind, key] = String(d.path).split('/');
  const bucket = kind === 'flags' ? p.flags : kind === 'segments' ? p.segments : null;
  if (!bucket) return p;
  if (msg.event === 'patch') bucket[key] = d.data;
  else delete bucket[key];
  return p;
}

const same = (a: EvaluatedFlag, b: EvaluatedFlag) => JSON.stringify(a) === JSON.stringify(b);

async function evaluate(c: C, kind: Kind) {
  const envId = await envFor(c, kind);
  if (envId instanceof Response) return envId;
  const context = await contextFrom(c);
  if (!context) return c.text('Invalid context', 400);
  if (kind === 'client' && !(await secureModeOk(c, envId, context))) return c.text('Secure mode hash missing or wrong', 400);
  const res = await hubFor(c.env, envId).getPayload(envId);
  if (!res) return c.text('Environment not ready', 503);
  const result = await evaluateAll(res.payload, context, { withReasons: c.req.query('withReasons') === 'true', only: kind });
  return c.json(result, 200, { 'Cache-Control': 'no-cache' });
}

async function stream(c: C, kind: Kind) {
  const envId = await envFor(c, kind);
  if (envId instanceof Response) return envId;
  const context = await contextFrom(c);
  if (!context) return c.text('Invalid context', 400);
  if (kind === 'client' && !(await secureModeOk(c, envId, context))) return c.text('Secure mode hash missing or wrong', 400);
  const withReasons = c.req.query('withReasons') === 'true';
  let payload: Payload = { flags: {}, segments: {} };
  let last: Record<string, EvaluatedFlag> = {};

  // Keep a copy of the payload, re-evaluate this context on each change, send only what changed.
  return sseFromHub(c.req.raw, c.env, envId, async (msg) => {
    payload = applyMessage(payload, msg);
    const next = await evaluateAll(payload, context, { withReasons, only: kind });
    if (msg.event === 'put') { last = next; return [{ event: 'put', data: next }]; }
    const events: { event: string; data: unknown }[] = [];
    for (const [key, v] of Object.entries(next)) if (!last[key] || !same(last[key], v)) events.push({ event: 'patch', data: { key, ...v } });
    for (const [key, v] of Object.entries(last)) if (!next[key]) events.push({ event: 'delete', data: { key, version: (v.version ?? 0) + 1 } });
    last = next;
    return events;
  });
}

async function ping(c: C, kind: Kind) {
  const envId = await envFor(c, kind);
  if (envId instanceof Response) return envId;
  return sseFromHub(c.req.raw, c.env, envId, () => [{ event: 'ping', data: '' }]);
}

/** Page view and click goals the browser SDK should watch: those measured by running experiments. */
async function browserGoals(env: Env, envId: string) {
  const running = await runningExperiments(env, envId);
  const keys = [...new Set(running.flatMap((x) => x.metrics.map((m) => m.key)))];
  if (!keys.length) return [];
  const rows = await env.DB.prepare(`SELECT m.key, m.kind, m.urls, m.selector FROM metrics m JOIN environments e ON e.project_id = m.project_id
    WHERE e.id = ? AND m.kind IN ('pageview', 'click') AND m.key IN (SELECT value FROM json_each(?))`).bind(envId, JSON.stringify(keys)).all<any>();
  return rows.results.map((m: any) => ({ key: m.key, kind: m.kind, urls: JSON.parse(m.urls), ...(m.kind === 'click' ? { selector: m.selector } : {}) }));
}

const GIF = Uint8Array.from(atob('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'), (ch) => ch.charCodeAt(0));

export function registerClientRoutes(app: Hono<{ Bindings: Env }>) {
  for (const p of ['/eval/*', '/ping/*', '/sdk/evalx/*', '/sdk/goals/*', '/events/*', '/a/*']) app.use(p, cors);

  // Mobile SDKs (Authorization: mobile key).
  app.get('/meval/:ctx', (c) => stream(c, 'mobile'));
  app.on('REPORT', '/meval', (c) => stream(c, 'mobile'));
  app.get('/mping', (c) => ping(c, 'mobile'));
  for (const p of ['/msdk/evalx/contexts/:ctx', '/msdk/evalx/users/:ctx']) app.get(p, (c) => evaluate(c, 'mobile'));
  for (const p of ['/msdk/evalx/context', '/msdk/evalx/user']) app.on('REPORT', p, (c) => evaluate(c, 'mobile'));
  for (const p of ['/mobile', '/mobile/events', '/mobile/events/bulk', '/mobile/events/diagnostic']) {
    app.post(p, async (c) => {
      const envId = await envFor(c, 'mobile');
      if (envId instanceof Response) return envId;
      return acceptEvents(c, envId, p.endsWith('diagnostic'), 'mobile');
    });
  }

  // Browser SDKs (client-side ID in the path).
  app.get('/eval/:envId/:ctx', (c) => stream(c, 'client'));
  app.on('REPORT', '/eval/:envId', (c) => stream(c, 'client'));
  app.get('/ping/:envId', (c) => ping(c, 'client'));
  for (const p of ['/sdk/evalx/:envId/contexts/:ctx', '/sdk/evalx/:envId/users/:ctx']) app.get(p, (c) => evaluate(c, 'client'));
  for (const p of ['/sdk/evalx/:envId/context', '/sdk/evalx/:envId/contexts', '/sdk/evalx/:envId/user', '/sdk/evalx/:envId/users']) app.on('REPORT', p, (c) => evaluate(c, 'client'));
  app.get('/sdk/goals/:envId', async (c) => {
    const envId = await envFor(c, 'client');
    if (envId instanceof Response) return envId;
    return c.json(await browserGoals(c.env, envId));
  });
  for (const p of ['/events/bulk/:envId', '/events/diagnostic/:envId']) {
    app.post(p, async (c) => {
      const envId = await envFor(c, 'client');
      if (envId instanceof Response) return envId;
      return acceptEvents(c, envId, p.includes('diagnostic'), 'client');
    });
  }
  app.get('/a/:gif', async (c) => {
    const id = (c.req.param('gif') ?? '').replace(/\.gif$/, '');
    const info = await lookupClientSideId(c.env, id);
    if (info && c.req.query('d')) {
      try {
        const events = JSON.parse(atob(c.req.query('d')!.replace(/-/g, '+').replace(/_/g, '/')));
        await acceptEvents(c, info.envId, false, 'client', events);
      } catch { /* ignore malformed beacons */ }
    }
    return c.body(GIF, 200, { 'Content-Type': 'image/gif', 'Cache-Control': 'no-store' });
  });
}
