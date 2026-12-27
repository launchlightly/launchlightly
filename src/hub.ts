import { DurableObject } from 'cloudflare:workers';
import { Payload, seedPayload } from './seed';

// One EnvHub per environment. It is the only writer for that environment, so the
// version counter only ever goes up, and it pushes every change to the edge
// Workers that hold SDK streams. Subscribers connect over WebSockets accepted with
// the Hibernation API, so the object sleeps (and bills no duration) between changes.

export interface HubMessage {
  event: 'put' | 'patch' | 'delete';
  data: unknown;
}

export class EnvHub extends DurableObject {
  private payload?: Payload;
  private version = 0;

  private async load(): Promise<Payload> {
    if (!this.payload) {
      this.payload = (await this.ctx.storage.get<Payload>('payload')) ?? seedPayload();
      this.version = (await this.ctx.storage.get<number>('version')) ?? 1;
    }
    return this.payload;
  }

  private async save(): Promise<void> {
    await this.ctx.storage.put({ payload: this.payload!, version: this.version });
  }

  private broadcast(msg: HubMessage): number {
    const text = JSON.stringify(msg);
    let sent = 0;
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.send(text);
        sent++;
      } catch {
        // Socket already closing; the runtime will call webSocketClose.
      }
    }
    return sent;
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const payload = await this.load();

    if (url.pathname === '/subscribe') {
      if (request.headers.get('Upgrade') !== 'websocket') return new Response('expected websocket', { status: 426 });
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      this.ctx.acceptWebSocket(server);
      server.send(JSON.stringify({ event: 'put', data: { path: '/', data: payload } } satisfies HubMessage));
      return new Response(null, { status: 101, webSocket: client });
    }

    if (url.pathname === '/payload') {
      return Response.json({ version: this.version, payload });
    }

    // Phase 0 debug routes: flip a flag, or restore the seed data.
    if (url.pathname === '/toggle' && request.method === 'POST') {
      const key = url.searchParams.get('flag') ?? '';
      const current = payload.flags[key];
      if (!current) return new Response('unknown flag', { status: 404 });
      this.version++;
      const updated = { ...current, on: !current.on, version: this.version };
      payload.flags[key] = updated;
      await this.save();
      const subscribers = this.broadcast({ event: 'patch', data: { path: `/flags/${key}`, data: updated } });
      return Response.json({ flag: updated, subscribers });
    }

    if (url.pathname === '/reset' && request.method === 'POST') {
      // Versions keep rising across a reset so SDKs never drop the new data as stale.
      const fresh = seedPayload();
      this.version++;
      for (const f of Object.values(fresh.flags)) f.version = this.version;
      for (const s of Object.values(fresh.segments)) s.version = this.version;
      this.payload = fresh;
      await this.save();
      const subscribers = this.broadcast({ event: 'put', data: { path: '/', data: fresh } });
      return Response.json({ version: this.version, subscribers });
    }

    if (url.pathname === '/stats') {
      return Response.json({ version: this.version, subscribers: this.ctx.getWebSockets().length });
    }

    return new Response('not found', { status: 404 });
  }

  async webSocketMessage(): Promise<void> {
    // Subscribers never send anything; nothing to do.
  }

  async webSocketClose(ws: WebSocket, code: number): Promise<void> {
    try {
      ws.close(code === 1005 ? 1000 : code, 'closing');
    } catch {
      // already closed
    }
  }
}
