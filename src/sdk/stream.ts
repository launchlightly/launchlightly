import type { Env } from '../env';
import type { HubMessage } from '../hub';

const HEARTBEAT_MS = 60_000;
const encoder = new TextEncoder();

export function hubFor(env: Env, envId: string) {
  return env.ENV_HUB.get(env.ENV_HUB.idFromName(envId));
}

/**
 * Opens an SSE response that relays the environment hub's messages. `transform` turns
 * each hub message into zero or more SSE events for this particular SDK (server streams
 * pass them through; client streams re-evaluate for their context).
 */
export async function sseFromHub(
  request: Request,
  env: Env,
  envId: string,
  transform: (msg: HubMessage) => Promise<{ event: string; data: unknown }[]> | { event: string; data: unknown }[],
  extraHeaders: Record<string, string> = {},
): Promise<Response> {
  const upstream = await hubFor(env, envId).fetch(`https://hub/subscribe?env=${encodeURIComponent(envId)}`, { headers: { Upgrade: 'websocket' } });
  const ws = upstream.webSocket;
  if (!ws) return new Response('service unavailable', { status: 503 });
  ws.accept();

  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const writer = writable.getWriter();
  let open = true;
  let chain: Promise<void> = Promise.resolve();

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

  const heartbeat = setInterval(() => write(':\n\n'), HEARTBEAT_MS);
  ws.addEventListener('message', (e) => {
    const msg = JSON.parse(e.data as string) as HubMessage;
    // Keep events in order even when a transform is async.
    chain = chain.then(async () => {
      try {
        for (const ev of await transform(msg)) write(`event: ${ev.event}\ndata: ${JSON.stringify(ev.data)}\n\n`);
      } catch (err) {
        console.error('stream transform failed', err);
      }
    });
  });
  ws.addEventListener('close', close);
  ws.addEventListener('error', close);
  request.signal?.addEventListener('abort', close);

  return new Response(readable, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-store',
      'X-Accel-Buffering': 'no',
      ...extraHeaders,
    },
  });
}
