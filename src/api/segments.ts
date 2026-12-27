import type { Hono } from 'hono';
import type { SegmentConfig } from '../compile';
import { hubFor } from '../sdk/stream';
import { actorOf, allowed, apiError, AppEnv, body, C, envByKey, KEY_RE, projectByKey } from './util';

function segmentJson(r: any) {
  const cfg = JSON.parse(r.config) as SegmentConfig;
  return { key: r.key, name: r.name, description: r.description, version: r.version, updatedAt: r.updated_at, ...cfg };
}

async function resolve(c: C) {
  const p = await projectByKey(c.env, c.req.param('p')!);
  const e = p && await envByKey(c.env, p.id, c.req.param('e')!);
  return e ? { p, e } : null;
}

export function registerSegmentRoutes(app: Hono<AppEnv>) {
  app.get('/api/v2/segments/:p/:e', async (c) => {
    const r = await resolve(c as C);
    if (!r) return apiError(c as C, 404, 'Environment not found');
    const rows = await c.env.DB.prepare('SELECT * FROM segments WHERE env_id = ? ORDER BY key').bind(r.e.id).all<any>();
    return c.json({ items: rows.results.map(segmentJson) });
  });

  app.get('/api/v2/segments/:p/:e/:s', async (c) => {
    const r = await resolve(c as C);
    if (!r) return apiError(c as C, 404, 'Environment not found');
    const row = await c.env.DB.prepare('SELECT * FROM segments WHERE env_id = ? AND key = ?').bind(r.e.id, c.req.param('s')).first<any>();
    return row ? c.json(segmentJson(row)) : apiError(c as C, 404, 'Segment not found');
  });

  // Create or replace. Send the version you loaded to avoid overwriting someone else's change.
  app.put('/api/v2/segments/:p/:e/:s', async (c) => {
    if (!allowed(c as C, 'writer')) return apiError(c as C, 403, 'Readers cannot change segments');
    const r = await resolve(c as C);
    if (!r) return apiError(c as C, 404, 'Environment not found');
    const key = c.req.param('s')!;
    if (!KEY_RE.test(key)) return apiError(c as C, 400, 'Segment key may use letters, numbers, dots, dashes and underscores');
    const b = await body<{ name?: string; description?: string; version?: number; comment?: string } & Partial<SegmentConfig>>(c as C);
    if (!b) return apiError(c as C, 400, 'Send JSON');
    const config: SegmentConfig = {
      included: b.included ?? [], excluded: b.excluded ?? [],
      includedContexts: b.includedContexts ?? [], excludedContexts: b.excludedContexts ?? [], rules: b.rules ?? [],
    };
    const res = await hubFor(c.env, r.e.id).upsertSegment(r.e.id, key, { name: b.name || key, description: b.description ?? '', config },
      b.version ?? null, actorOf(c as C), b.comment ?? '');
    if (!res.ok) return apiError(c as C, (res as any).status, (res as any).error);
    return c.json({ key, name: b.name || key, description: b.description ?? '', version: (res as any).value.version, ...config });
  });

  app.delete('/api/v2/segments/:p/:e/:s', async (c) => {
    if (!allowed(c as C, 'writer')) return apiError(c as C, 403, 'Readers cannot delete segments');
    const r = await resolve(c as C);
    if (!r) return apiError(c as C, 404, 'Environment not found');
    const res = await hubFor(c.env, r.e.id).deleteSegment(r.e.id, c.req.param('s')!, actorOf(c as C), '');
    if (!res.ok) return apiError(c as C, (res as any).status, (res as any).error);
    return c.body(null, 204);
  });
}
