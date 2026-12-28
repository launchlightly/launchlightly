import type { Context, Hono } from 'hono';
import type { Env } from '../env';
import type { HubMessage, Payload } from '../hub';
import { evaluateAll, EvaluatedFlag, isValidContext } from '../evaluate';
import { decodeContext, readJsonBody } from './context';
import { lookupClientSideId, lookupSecretKey } from './keys';
import { hubFor, sseFromHub } from './stream';
import { cors } from './client';

// Flag Delivery v2 (FDv2), the newer protocol LaunchDarkly's SDKs can opt into. A transfer is
// `server-intent`, then `put-object` / `delete-object` events, then `payload-transferred` with a
// state the SDK sends back as `basis` when it reconnects. If the basis still matches, the server
// answers with intent `none` and sends nothing more until something changes.
// Server SDKs get flag and segment objects; client and mobile SDKs get `flag-eval` results.

type C = Context<{ Bindings: Env }>;
type Ev = { event: string; data: unknown };

const PAYLOAD_ID = 'launchlightly';
const stateOf = (version: number) => `fw:${version}`;

export function payloadVersion(p: Payload): number {
  let v = 0;
  for (const f of Object.values(p.flags)) v = Math.max(v, f.version ?? 0);
  for (const s of Object.values(p.segments)) v = Math.max(v, s.version ?? 0);
  return v;
}

function fullServerTransfer(p: Payload, reason: string): Ev[] {
  const version = payloadVersion(p);
  return [
    { event: 'server-intent', data: { payloads: [{ id: PAYLOAD_ID, target: version, intentCode: 'xfer-full', reason }] } },
    ...Object.entries(p.flags).map(([key, object]) => ({ event: 'put-object', data: { kind: 'flag', key, version: object.version, object } })),
    ...Object.entries(p.segments).map(([key, object]) => ({ event: 'put-object', data: { kind: 'segment', key, version: object.version, object } })),
    { event: 'payload-transferred', data: { state: stateOf(version), version } },
  ];
}

const noChange = (version: number): Ev[] => [
  { event: 'server-intent', data: { payloads: [{ id: PAYLOAD_ID, target: version, intentCode: 'none', reason: 'up-to-date' }] } },
];

function serverChange(msg: HubMessage): Ev[] {
  const d = msg.data as any;
  if (msg.event === 'put') return fullServerTransfer(d.data, 'payload-missing');
  const [, bucket, key] = String(d.path).split('/');
  const kind = bucket === 'flags' ? 'flag' : 'segment';
  const version = msg.event === 'patch' ? d.data.version : d.version;
  return [
    msg.event === 'patch'
      ? { event: 'put-object', data: { kind, key, version, object: d.data } }
      : { event: 'delete-object', data: { kind, key, version } },
    { event: 'payload-transferred', data: { state: stateOf(version), version } },
  ];
}

// ---- client and mobile: evaluated results ----
function evalTransfer(results: Record<string, EvaluatedFlag>, version: number, full: boolean, removed: string[] = []): Ev[] {
  return [
    { event: 'server-intent', data: { payloads: [{ id: PAYLOAD_ID, target: version, intentCode: full ? 'xfer-full' : 'xfer-changes', reason: full ? 'payload-missing' : 'stale' }] } },
    ...Object.entries(results).map(([key, r]) => ({ event: 'put-object', data: { kind: 'flag-eval', key, version: r.version ?? version, object: r } })),
    ...removed.map((key) => ({ event: 'delete-object', data: { kind: 'flag-eval', key, version } })),
    { event: 'payload-transferred', data: { state: stateOf(version), version } },
  ];
}

async function evalCaller(c: C): Promise<{ envId: string; only: 'client' | 'mobile' } | Response> {
  const auth = (c.req.header('Authorization') ?? '').trim();
  if (auth.startsWith('mob-')) {
    const info = await lookupSecretKey(c.env, auth, 'mobile');
    return info ? { envId: info.envId, only: 'mobile' } : c.text('Invalid mobile key', 401);
  }
  const info = await lookupClientSideId(c.env, auth || (c.req.query('envId') ?? ''));
  return info ? { envId: info.envId, only: 'client' } : c.text('Unknown environment', 401);
}

async function evalContext(c: C) {
  const ctx = c.req.method === 'GET' ? decodeContext(c.req.param('ctx') ?? '') : await readJsonBody(c.req.raw);
  return ctx && isValidContext(ctx) ? ctx : null;
}

const asSse = (events: Ev[]) => events;

export function registerFdv2Routes(app: Hono<{ Bindings: Env }>) {
  for (const p of ['/sdk/poll/eval', '/sdk/poll/eval/*', '/sdk/stream/eval', '/sdk/stream/eval/*']) app.use(p, cors);

  // ---- server SDKs ----
  app.get('/sdk/poll', async (c) => {
    const info = await lookupSecretKey(c.env, c.req.header('Authorization') ?? null, 'sdk');
    if (!info) return c.text('Invalid SDK key', 401);
    const res = await hubFor(c.env, info.envId).getPayload(info.envId);
    if (!res) return c.text('Environment not ready', 503);
    const version = payloadVersion(res.payload);
    const events = c.req.query('basis') === stateOf(version) ? noChange(version) : fullServerTransfer(res.payload, 'payload-missing');
    return c.json({ events }, 200, { 'Cache-Control': 'no-cache', 'x-ld-envid': info.envId });
  });

  app.get('/sdk/stream', async (c) => {
    const info = await lookupSecretKey(c.env, c.req.header('Authorization') ?? null, 'sdk');
    if (!info) return c.text('Invalid SDK key', 401);
    const basis = c.req.query('basis');
    let first = true;
    return sseFromHub(c.req.raw, c.env, info.envId, (msg) => {
      if (first && msg.event === 'put') {
        first = false;
        const p = (msg.data as any).data as Payload;
        const version = payloadVersion(p);
        return basis === stateOf(version) ? noChange(version) : fullServerTransfer(p, 'payload-missing');
      }
      return serverChange(msg);
    }, { 'x-ld-envid': info.envId });
  });

  // ---- client and mobile SDKs ----
  const poll = async (c: C) => {
    const who = await evalCaller(c);
    if (who instanceof Response) return who;
    const context = await evalContext(c);
    if (!context) return c.text('Invalid context', 400);
    const res = await hubFor(c.env, who.envId).getPayload(who.envId);
    if (!res) return c.text('Environment not ready', 503);
    const version = payloadVersion(res.payload);
    const results = await evaluateAll(res.payload, context, { withReasons: c.req.query('withReasons') === 'true', only: who.only });
    return c.json({ events: evalTransfer(results, version, true) }, 200, { 'Cache-Control': 'no-cache', 'x-ld-envid': who.envId });
  };
  app.get('/sdk/poll/eval/:ctx', poll);
  app.post('/sdk/poll/eval', poll);

  const stream = async (c: C) => {
    const who = await evalCaller(c);
    if (who instanceof Response) return who;
    const context = await evalContext(c);
    if (!context) return c.text('Invalid context', 400);
    const withReasons = c.req.query('withReasons') === 'true';
    let payload: Payload = { flags: {}, segments: {} };
    let last: Record<string, EvaluatedFlag> = {};
    return sseFromHub(c.req.raw, c.env, who.envId, async (msg) => {
      const d = msg.data as any;
      if (msg.event === 'put') payload = structuredClone(d.data);
      else {
        const [, bucket, key] = String(d.path).split('/');
        const target = bucket === 'flags' ? payload.flags : payload.segments;
        if (msg.event === 'patch') target[key] = d.data; else delete target[key];
      }
      const version = payloadVersion(payload);
      const next = await evaluateAll(payload, context, { withReasons, only: who.only });
      if (msg.event === 'put') { last = next; return asSse(evalTransfer(next, version, true)); }
      const changed = Object.fromEntries(Object.entries(next).filter(([k, v]) => JSON.stringify(last[k]) !== JSON.stringify(v)));
      const removed = Object.keys(last).filter((k) => !next[k]);
      last = next;
      if (!Object.keys(changed).length && !removed.length) return [];
      return evalTransfer(changed, version, false, removed);
    }, { 'x-ld-envid': who.envId });
  };
  app.get('/sdk/stream/eval/:ctx', stream);
  app.post('/sdk/stream/eval', stream);
}
