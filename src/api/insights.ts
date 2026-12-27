import type { Hono } from 'hono';
import { evaluateAll } from '../evaluate';
import { hubFor } from '../sdk/stream';
import { apiError, AppEnv, C, envByKey, projectByKey } from './util';

async function resolve(c: C) {
  const p = await projectByKey(c.env, c.req.param('p')!);
  const e = p && await envByKey(c.env, p.id, c.req.param('e')!);
  return e ? { p, e } : null;
}

const HOUR = 3600_000;

export function registerInsightRoutes(app: Hono<AppEnv>) {
  // Evaluations per flag over the last `days` (default 7): totals, per variation, last hour seen.
  app.get('/api/v2/insights/:p/:e/flags', async (c) => {
    const r = await resolve(c as C);
    if (!r) return apiError(c as C, 404, 'Environment not found');
    const since = Math.floor(Date.now() / HOUR) - 24 * Math.min(90, Number(c.req.query('days') ?? 7));
    const rows = await c.env.DB.prepare(`SELECT flag_key, variation, SUM(count) AS n, MAX(hour) AS last FROM eval_counts
      WHERE env_id = ? AND hour >= ? GROUP BY flag_key, variation`).bind(r.e.id, since).all<any>();
    const lastEver = await c.env.DB.prepare('SELECT flag_key, MAX(hour) AS last FROM eval_counts WHERE env_id = ? GROUP BY flag_key').bind(r.e.id).all<any>();
    const out: Record<string, { total: number; byVariation: Record<string, number>; lastEvaluated: number | null }> = {};
    for (const x of rows.results) {
      const f = (out[x.flag_key] ??= { total: 0, byVariation: {}, lastEvaluated: null });
      f.total += x.n;
      f.byVariation[x.variation] = x.n;
    }
    for (const x of lastEver.results) {
      const f = (out[x.flag_key] ??= { total: 0, byVariation: {}, lastEvaluated: null });
      f.lastEvaluated = x.last * HOUR;
    }
    return c.json({ items: out });
  });

  // Hourly series for one flag.
  app.get('/api/v2/insights/:p/:e/flags/:f', async (c) => {
    const r = await resolve(c as C);
    if (!r) return apiError(c as C, 404, 'Environment not found');
    const since = Math.floor(Date.now() / HOUR) - 24 * Math.min(90, Number(c.req.query('days') ?? 7));
    const rows = await c.env.DB.prepare('SELECT hour, variation, count FROM eval_counts WHERE env_id = ? AND flag_key = ? AND hour >= ? ORDER BY hour')
      .bind(r.e.id, c.req.param('f'), since).all<any>();
    return c.json({ items: rows.results.map((x) => ({ time: x.hour * HOUR, variation: x.variation, count: x.count })) });
  });

  app.get('/api/v2/insights/:p/:e/events', async (c) => {
    const r = await resolve(c as C);
    if (!r) return apiError(c as C, 404, 'Environment not found');
    const since = Math.floor(Date.now() / HOUR) - 24 * 7;
    const rows = await c.env.DB.prepare('SELECT event_key, SUM(count) AS n, SUM(sum) AS total, MAX(hour) AS last FROM custom_counts WHERE env_id = ? AND hour >= ? GROUP BY event_key ORDER BY n DESC')
      .bind(r.e.id, since).all<any>();
    return c.json({ items: rows.results.map((x) => ({ key: x.event_key, count: x.n, sum: x.total, lastSeen: x.last * HOUR })) });
  });

  app.get('/api/v2/sdks/:p/:e', async (c) => {
    const r = await resolve(c as C);
    if (!r) return apiError(c as C, 404, 'Environment not found');
    const rows = await c.env.DB.prepare('SELECT * FROM sdk_instances WHERE env_id = ? AND last_seen > ? ORDER BY last_seen DESC LIMIT 200')
      .bind(r.e.id, Date.now() - 30 * 86400_000).all<any>();
    return c.json({ items: rows.results.map((x) => ({ id: x.instance_id, source: x.source, sdk: x.sdk, version: x.version, platform: x.platform, firstSeen: x.first_seen, lastSeen: x.last_seen })) });
  });

  app.get('/api/v2/contexts/:p/:e', async (c) => {
    const r = await resolve(c as C);
    if (!r) return apiError(c as C, 404, 'Environment not found');
    const q = (c.req.query('q') ?? '').trim();
    const like = `%${q.replace(/[!%_]/g, (m) => `!${m}`)}%`;
    const rows = await c.env.DB.prepare(`SELECT kind, key, name, attributes, last_seen FROM contexts WHERE env_id = ?
      ${q ? "AND (key LIKE ? ESCAPE '!' OR name LIKE ? ESCAPE '!')" : ''} ORDER BY last_seen DESC LIMIT 100`)
      .bind(r.e.id, ...(q ? [like, like] : [])).all<any>();
    return c.json({ items: rows.results.map((x) => ({ kind: x.kind, key: x.key, name: x.name, attributes: JSON.parse(x.attributes), lastSeen: x.last_seen })) });
  });

  // What every flag gives one stored context right now (with reasons).
  app.get('/api/v2/contexts/:p/:e/:kind/:key/flags', async (c) => {
    const r = await resolve(c as C);
    if (!r) return apiError(c as C, 404, 'Environment not found');
    const row = await c.env.DB.prepare('SELECT attributes FROM contexts WHERE env_id = ? AND kind = ? AND key = ?')
      .bind(r.e.id, c.req.param('kind'), c.req.param('key')).first<any>();
    const context = row ? JSON.parse(row.attributes) : { kind: c.req.param('kind'), key: c.req.param('key') };
    const res = await hubFor(c.env, r.e.id).getPayload(r.e.id);
    if (!res) return apiError(c as C, 404, 'Environment not found');
    return c.json({ context, flags: await evaluateAll(res.payload, context, { withReasons: true }) });
  });

  // Live events: while polled, SDK events for this environment are kept in memory by its hub.
  app.get('/api/v2/live-events/:p/:e', async (c) => {
    const r = await resolve(c as C);
    if (!r) return apiError(c as C, 404, 'Environment not found');
    const key = `live:${r.e.id}`;
    if (!(await c.env.FLAGS_KV.get(key))) await c.env.FLAGS_KV.put(key, '1', { expirationTtl: 300 });
    const res = await hubFor(c.env, r.e.id).liveEvents(Number(c.req.query('since') ?? 0));
    const live = res as { seq: number; items: unknown[] };
    return c.json({ seq: live.seq, items: live.items, eventsMode: c.env.EVENTS_MODE ?? 'summary' });
  });
}
