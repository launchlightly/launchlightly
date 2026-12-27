import { evaluateAll } from './evaluate';
import type { HubMessage } from './hub';
import type { Payload } from './seed';

export { EnvHub } from './hub';

interface Env {
  ENV_HUB: DurableObjectNamespace;
  SPIKE_ENV_ID: string;
  SPIKE_SDK_KEY: string;
  DEBUG_ROUTES: string;
}

const HEARTBEAT_MS = 60_000;
const encoder = new TextEncoder();

function hub(env: Env, envId: string): DurableObjectStub {
  return env.ENV_HUB.get(env.ENV_HUB.idFromName(envId));
}

// Phase 0: one environment, one SDK key. Returns the environment id or null.
function authSdkKey(request: Request, env: Env): string | null {
  const raw = (request.headers.get('Authorization') ?? '').trim();
  const key = raw.replace(/^api_key\s+/i, '');
  return key && key === env.SPIKE_SDK_KEY ? env.SPIKE_ENV_ID : null;
}

async function loadPayload(env: Env, envId: string): Promise<{ version: number; payload: Payload }> {
  const res = await hub(env, envId).fetch('https://hub/payload');
  return res.json();
}

// SSE stream for server-side SDKs (GET /all). The Worker holds the SDK's HTTP
// connection and subscribes to the environment hub over a WebSocket; every hub
// message becomes one SSE event.
async function streamAll(request: Request, env: Env, envId: string): Promise<Response> {
  const upstream = await hub(env, envId).fetch('https://hub/subscribe', { headers: { Upgrade: 'websocket' } });
  const ws = upstream.webSocket;
  if (!ws) return new Response('stream unavailable', { status: 503 });
  ws.accept();

  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const writer = writable.getWriter();
  let open = true;

  const close = () => {
    if (!open) return;
    open = false;
    clearInterval(heartbeat);
    try { ws.close(1000, 'stream closed'); } catch { /* already closed */ }
    writer.close().catch(() => {});
  };
  const write = (text: string) => {
    if (!open) return;
    writer.write(encoder.encode(text)).catch(close); // fails once the SDK disconnects
  };

  const heartbeat = setInterval(() => write(':heartbeat\n\n'), HEARTBEAT_MS);
  ws.addEventListener('message', (e) => {
    const msg = JSON.parse(e.data as string) as HubMessage;
    write(`event: ${msg.event}\ndata: ${JSON.stringify(msg.data)}\n\n`);
  });
  ws.addEventListener('close', close);
  // Fires when the SDK disconnects (needs the enable_request_signal flag).
  request.signal?.addEventListener('abort', close);
  ws.addEventListener('error', close);

  return new Response(readable, {
    headers: { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache', 'X-Accel-Buffering': 'no' },
  });
}

function decodeContext(b64: string): Record<string, unknown> | null {
  try {
    const norm = b64.replace(/-/g, '+').replace(/_/g, '/');
    const bytes = Uint8Array.from(atob(norm + '==='.slice((norm.length + 3) % 4)), (c) => c.charCodeAt(0));
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return null;
  }
}

async function drainAccepted(request: Request): Promise<Response> {
  // Phase 0 accepts and drops analytics and diagnostic events. SDKs only need a 2xx.
  await request.arrayBuffer().catch(() => undefined);
  return new Response(null, { status: 202 });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method;

    if (path === '/status' && method === 'GET') {
      return Response.json({ status: 'healthy', phase: 0 });
    }

    // Debug routes for the spike and its tests. Off unless DEBUG_ROUTES is "true".
    if (path.startsWith('/debug/') && env.DEBUG_ROUTES === 'true' && method === 'POST') {
      const target = new URL(`https://hub/${path.slice('/debug/'.length)}${url.search}`);
      return hub(env, env.SPIKE_ENV_ID).fetch(target.toString(), { method: 'POST' });
    }
    if (path === '/debug/stats' && env.DEBUG_ROUTES === 'true') {
      return hub(env, env.SPIKE_ENV_ID).fetch('https://hub/stats');
    }

    // Server-side SDK endpoints: all need the SDK key.
    const serverPaths = ['/all', '/sdk/latest-all', '/bulk', '/diagnostic'];
    const isEvalx = path.startsWith('/sdk/evalx/contexts/') || path.startsWith('/sdk/evalx/users/') ||
      path === '/sdk/evalx/context' || path === '/sdk/evalx/user';
    if (serverPaths.includes(path) || isEvalx) {
      const envId = authSdkKey(request, env);
      if (!envId) return new Response('unauthorized', { status: 401 });

      if (path === '/all' && method === 'GET') return streamAll(request, env, envId);

      if (path === '/sdk/latest-all' && method === 'GET') {
        const { version, payload } = await loadPayload(env, envId);
        const etag = `"${version}"`;
        if (request.headers.get('If-None-Match') === etag) return new Response(null, { status: 304, headers: { ETag: etag } });
        return Response.json(payload, { headers: { ETag: etag } });
      }

      if ((path === '/bulk' || path === '/diagnostic') && method === 'POST') return drainAccepted(request);

      if (isEvalx && (method === 'GET' || method === 'REPORT')) {
        const context = method === 'GET'
          ? decodeContext(path.split('/').pop() ?? '')
          : await request.json<Record<string, unknown>>().catch(() => null);
        if (!context) return new Response('invalid context', { status: 400 });
        const { payload } = await loadPayload(env, envId);
        const result = await evaluateAll(payload, context, {
          clientSideOnly: false,
          withReasons: url.searchParams.get('withReasons') === 'true',
        });
        return Response.json(result);
      }

      return new Response('method not allowed', { status: 405 });
    }

    return new Response('not found', { status: 404 });
  },
};
