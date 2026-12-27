import type { Context, Hono } from 'hono';
import type { Env } from '../env';
import type { HubMessage } from '../hub';
import { evaluateAll } from '../evaluate';
import { decodeContext, readJsonBody } from './context';
import { lookupSecretKey } from './keys';
import { hubFor, sseFromHub } from './stream';
import { acceptEvents } from './events';

// Endpoints used by LaunchDarkly's server-side SDKs. Paths and payloads match the
// Relay Proxy's documented endpoint list, so the SDKs' relay settings work unchanged.

type C = Context<{ Bindings: Env }>;

async function serverEnv(c: C): Promise<string | Response> {
  const info = await lookupSecretKey(c.env, c.req.header('Authorization') ?? null, 'sdk');
  return info ? info.envId : c.text('Invalid SDK key', 401);
}

async function payloadOr503(c: C, envId: string) {
  const res = await hubFor(c.env, envId).getPayload(envId);
  return res ?? null;
}

function etagged(c: C, version: number, body: unknown) {
  const etag = `"fw-${version}"`;
  if (c.req.header('If-None-Match') === etag) return c.body(null, 304, { ETag: etag });
  return c.json(body, 200, { ETag: etag, 'Cache-Control': 'no-cache' });
}

// The old /flags stream only carries flags, with paths relative to the flag map.
function flagsOnly(msg: HubMessage): { event: string; data: unknown }[] {
  const d = msg.data as any;
  if (msg.event === 'put') return [{ event: 'put', data: { path: '/', data: d.data.flags } }];
  if (typeof d.path === 'string' && d.path.startsWith('/flags/')) {
    return [{ event: msg.event, data: { ...d, path: d.path.slice('/flags'.length) } }];
  }
  return [];
}

export function registerServerRoutes(app: Hono<{ Bindings: Env }>) {
  app.get('/all', async (c) => {
    const envId = await serverEnv(c);
    if (envId instanceof Response) return envId;
    return sseFromHub(c.req.raw, c.env, envId, (msg) => [{ event: msg.event, data: msg.data }]);
  });

  app.get('/flags', async (c) => {
    const envId = await serverEnv(c);
    if (envId instanceof Response) return envId;
    return sseFromHub(c.req.raw, c.env, envId, flagsOnly);
  });

  // Polling. latest-* is what server SDKs use in polling mode; /sdk/flags is the PHP SDK.
  const polling: [string, (p: { flags: any; segments: any }, key?: string) => unknown][] = [
    ['/sdk/latest-all', (p) => p],
    ['/sdk/latest-flags', (p) => p.flags],
    ['/sdk/latest-flags/:key', (p, k) => p.flags[k!]],
    ['/sdk/latest-segments', (p) => p.segments],
    ['/sdk/latest-segments/:key', (p, k) => p.segments[k!]],
    ['/sdk/flags', (p) => p.flags],
    ['/sdk/flags/:key', (p, k) => p.flags[k!]],
    ['/sdk/segments/:key', (p, k) => p.segments[k!]],
  ];
  for (const [path, pick] of polling) {
    app.get(path, async (c) => {
      const envId = await serverEnv(c);
      if (envId instanceof Response) return envId;
      const res = await payloadOr503(c, envId);
      if (!res) return c.text('Environment not ready', 503);
      const body = pick(res.payload, c.req.param('key'));
      if (body === undefined) return c.text('Not found', 404);
      return etagged(c, res.version, body);
    });
  }

  // Evaluate every flag for one context, on the server.
  const evalx = async (c: C, context: Record<string, unknown> | null) => {
    const envId = await serverEnv(c);
    if (envId instanceof Response) return envId;
    if (!context) return c.text('Invalid context', 400);
    const res = await payloadOr503(c, envId);
    if (!res) return c.text('Environment not ready', 503);
    return c.json(await evaluateAll(res.payload, context, { clientSideOnly: false, withReasons: c.req.query('withReasons') === 'true' }));
  };
  for (const p of ['/sdk/evalx/contexts/:ctx', '/sdk/evalx/users/:ctx']) app.get(p, (c) => evalx(c, decodeContext(c.req.param('ctx')!)));
  for (const p of ['/sdk/evalx/context', '/sdk/evalx/user']) app.on('REPORT', p, async (c) => evalx(c, await readJsonBody(c.req.raw)));

  for (const p of ['/bulk', '/diagnostic']) {
    app.post(p, async (c) => {
      const envId = await serverEnv(c);
      if (envId instanceof Response) return envId;
      return acceptEvents(c, envId, p === '/diagnostic');
    });
  }
}
