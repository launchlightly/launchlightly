import type { Context } from 'hono';
import type { Env } from '../env';

// Phase 1 accepts analytics and diagnostic events and drops them; phase 3 turns them
// into evaluation counts, contexts and the connected-SDKs list. Handles gzip bodies.
export async function readEventBody(request: Request): Promise<unknown> {
  let stream = request.body;
  if (!stream) return null;
  if ((request.headers.get('Content-Encoding') ?? '').toLowerCase() === 'gzip') {
    stream = stream.pipeThrough(new DecompressionStream('gzip'));
  }
  try {
    return JSON.parse(await new Response(stream).text());
  } catch {
    return null;
  }
}

export async function acceptEvents(c: Context<{ Bindings: Env }>, _envId: string, _diagnostic: boolean,
  _source: 'server' | 'client' | 'mobile' = 'server', parsed?: unknown): Promise<Response> {
  if (parsed === undefined) await readEventBody(c.req.raw);
  return c.body(null, 202);
}
