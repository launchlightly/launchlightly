import { recordMigrationOps } from '../release/migration';
import { exportEvents } from '../integrations/export';
import type { Context } from 'hono';
import type { Env } from '../env';
import { hubFor } from './stream';
import { runningExperiments } from '../api/experiments';

// Analytics and diagnostic events from SDKs. The SDK always gets 202 straight away; the
// work happens after the response. EVENTS_MODE: off (drop), summary (evaluation and custom
// event counts, connected SDKs), full (adds the contexts list and the live events view).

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

type Source = 'server' | 'client' | 'mobile';

export async function acceptEvents(c: Context<{ Bindings: Env }>, envId: string, diagnostic: boolean,
  source: Source = 'server', parsed?: unknown): Promise<Response> {
  const body = parsed === undefined ? await readEventBody(c.req.raw) : parsed;
  if (body && !diagnostic) {
    const exp = Promise.all([
      exportEvents(c.env, envId, source, body).catch((e) => console.error('data export failed', e)),
      recordMigrationOps(c.env, envId, body).catch((e) => console.error('migration events failed', e)),
    ]);
    try { c.executionCtx.waitUntil(exp); } catch { await exp; }
  }
  if (body && (c.env.EVENTS_MODE ?? 'summary') !== 'off') {
    const work = processEvents(c.env, envId, source, diagnostic, body).catch((e) => console.error('event processing failed', e));
    try { c.executionCtx.waitUntil(work); } catch { await work; }
  }
  return c.body(null, 202);
}

const liveMemo = new Map<string, { on: boolean; until: number }>();
async function liveWatched(env: Env, envId: string): Promise<boolean> {
  const hit = liveMemo.get(envId);
  if (hit && hit.until > Date.now()) return hit.on;
  const on = !!(await env.FLAGS_KV.get(`live:${envId}`));
  liveMemo.set(envId, { on, until: Date.now() + 10_000 });
  return on;
}

/** Splits a (possibly multi-kind) context into its single-kind parts. */
function contextParts(ctx: any): { kind: string; key: string; name?: string; attrs: any }[] {
  if (!ctx || typeof ctx !== 'object') return [];
  if (ctx.kind === 'multi') {
    return Object.entries(ctx).filter(([k]) => k !== 'kind').map(([kind, v]: [string, any]) => ({ kind, key: String(v?.key ?? ''), name: v?.name, attrs: { kind, ...v } }));
  }
  if (ctx.key === undefined) return [];
  const kind = ctx.kind ?? 'user';
  return [{ kind, key: String(ctx.key), name: ctx.name, attrs: { ...ctx, kind } }];
}

const MAX_CONTEXTS_PER_POST = 50;

export async function processEvents(env: Env, envId: string, source: Source, diagnostic: boolean, body: unknown): Promise<void> {
  const db = env.DB;
  const now = Date.now();
  const mode = env.EVENTS_MODE ?? 'summary';

  if (diagnostic) {
    const d = body as any;
    const id = d?.id?.diagnosticId;
    if (!id) return;
    if (d.kind === 'diagnostic-init') {
      await db.prepare(`INSERT INTO sdk_instances (env_id, instance_id, source, sdk, version, platform, first_seen, last_seen)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (env_id, instance_id) DO UPDATE SET last_seen = excluded.last_seen`)
        .bind(envId, id, source, String(d.sdk?.name ?? 'unknown'), String(d.sdk?.version ?? ''),
          [d.platform?.name, d.platform?.osName, d.platform?.nodeVersion ?? d.platform?.goVersion ?? d.platform?.javaVersion].filter(Boolean).join(' '), now, now).run();
    } else {
      await db.prepare('UPDATE sdk_instances SET last_seen = ? WHERE env_id = ? AND instance_id = ?').bind(now, envId, id).run();
    }
    return;
  }

  const events = Array.isArray(body) ? body : [];
  const stmts: D1PreparedStatement[] = [];
  const counts = new Map<string, number>();
  const custom = new Map<string, { count: number; sum: number }>();
  const seen = new Map<string, { kind: string; key: string; name?: string; attrs: any }>();

  for (const e of events as any[]) {
    if (e?.kind === 'summary' && e.features) {
      const hour = Math.floor((e.endDate ?? now) / 3600_000);
      for (const [flagKey, f] of Object.entries<any>(e.features)) {
        for (const ctr of f.counters ?? []) {
          const k = `${flagKey}\u0000${ctr.unknown ? -1 : ctr.variation ?? -1}\u0000${hour}`;
          counts.set(k, (counts.get(k) ?? 0) + (Number(ctr.count) || 0));
        }
      }
    } else if ((e?.kind === 'custom' || e?.kind === 'pageview' || e?.kind === 'click') && e.key) {
      const hour = Math.floor((e.creationDate ?? now) / 3600_000);
      const k = `${e.key}\u0000${hour}`;
      const cur = custom.get(k) ?? { count: 0, sum: 0 };
      cur.count++; cur.sum += Number(e.metricValue) || 0;
      custom.set(k, cur);
    }
    if (mode === 'full' && (e?.kind === 'index' || e?.kind === 'identify' || e?.kind === 'feature')) {
      for (const p of contextParts(e.context)) if (seen.size < MAX_CONTEXTS_PER_POST) seen.set(`${p.kind}\u0000${p.key}`, p);
    }
  }

  stmts.push(...(await experimentStatements(env, envId, events, now)));

  for (const [k, n] of counts) {
    const [flagKey, variation, hour] = k.split('\u0000');
    stmts.push(db.prepare(`INSERT INTO eval_counts (env_id, flag_key, variation, hour, count) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (env_id, flag_key, variation, hour) DO UPDATE SET count = count + excluded.count`).bind(envId, flagKey, Number(variation), Number(hour), n));
  }
  for (const [k, v] of custom) {
    const [key, hour] = k.split('\u0000');
    stmts.push(db.prepare(`INSERT INTO custom_counts (env_id, event_key, hour, count, sum) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (env_id, event_key, hour) DO UPDATE SET count = count + excluded.count, sum = sum + excluded.sum`).bind(envId, key, Number(hour), v.count, v.sum));
  }
  for (const p of seen.values()) {
    stmts.push(db.prepare(`INSERT INTO contexts (env_id, kind, key, name, attributes, last_seen) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT (env_id, kind, key) DO UPDATE SET name = excluded.name, attributes = excluded.attributes, last_seen = excluded.last_seen`)
      .bind(envId, p.kind, p.key, p.name ?? null, JSON.stringify(p.attrs), now));
  }
  if (stmts.length) await db.batch(stmts);

  if (mode === 'full' && events.length && (await liveWatched(env, envId))) {
    await hubFor(env, envId).pushLive(events.slice(0, 100).map((e: any) => ({ ...e, _source: source })));
  }
}

/** The key of the part of a context with the given kind, from `context` or `contextKeys`. */
function keyOfKind(e: any, kind: string): string | null {
  if (e?.contextKeys && typeof e.contextKeys === 'object') {
    const k = e.contextKeys[kind];
    return k === undefined || k === null ? null : String(k);
  }
  if (typeof e?.userKey === 'string' && kind === 'user') return e.userKey;
  const part = contextParts(e?.context).find((p) => p.kind === kind);
  return part ? part.key : null;
}

const CHUNK = 1000;

/**
 * Exposures from feature events the SDK marked `inExperiment`, and conversions from
 * custom, page view and click events whose key a running experiment measures. A
 * conversion only counts for a context already exposed in the same iteration. Rows are
 * grouped and written as JSON arrays, one statement per 1,000 contexts.
 */
async function experimentStatements(env: Env, envId: string, events: any[], now: number): Promise<D1PreparedStatement[]> {
  if (!events.some((e) => e?.kind === 'feature' || e?.kind === 'custom' || e?.kind === 'pageview' || e?.kind === 'click')) return [];
  const running = await runningExperiments(env, envId);
  if (!running.length) return [];
  const db = env.DB;
  const exposures = new Map<string, Map<string, [number, number]>>(); // experiment id -> context key -> [variation, at]
  const conversions = new Map<string, Map<string, [number, number]>>(); // experiment id + metric -> context key -> [count, sum]
  for (const e of events) {
    if (e?.kind === 'feature' && e.reason?.inExperiment) {
      const x = running.find((r) => r.flagKey === e.key);
      const key = x && keyOfKind(e, x.contextKind);
      if (!x || !key || !Number.isInteger(e.variation)) continue;
      const m = exposures.get(x.id) ?? new Map();
      if (!m.has(key)) m.set(key, [e.variation, e.creationDate ?? now]);
      exposures.set(x.id, m);
    } else if ((e?.kind === 'custom' || e?.kind === 'pageview' || e?.kind === 'click') && e.key) {
      for (const x of running) {
        for (const metric of x.metrics) {
          if (metric.eventKey !== e.key) continue;
          const key = keyOfKind(e, x.contextKind);
          if (!key) continue;
          const id = `${x.id}\u0000${metric.key}`;
          const m = conversions.get(id) ?? new Map();
          const cur = m.get(key) ?? [0, 0];
          const value = Number(e.metricValue);
          m.set(key, [cur[0] + 1, cur[1] + (Number.isFinite(value) ? value : 0)]);
          conversions.set(id, m);
        }
      }
    }
  }
  const out: D1PreparedStatement[] = [];
  const chunks = <T>(a: T[]) => { const r: T[][] = []; for (let i = 0; i < a.length; i += CHUNK) r.push(a.slice(i, i + CHUNK)); return r; };
  for (const [id, m] of exposures) {
    const x = running.find((r) => r.id === id)!;
    for (const c of chunks([...m].map(([k, [v, at]]) => [k, v, at]))) {
      out.push(db.prepare(`INSERT INTO exp_exposures (experiment_id, iteration, context_key, variation, first_at)
        SELECT ?, ?, json_extract(value, '$[0]'), json_extract(value, '$[1]'), json_extract(value, '$[2]') FROM json_each(?) WHERE true
        ON CONFLICT (experiment_id, iteration, context_key) DO NOTHING`).bind(x.id, x.iteration, JSON.stringify(c)));
    }
  }
  for (const [id, m] of conversions) {
    const [xid, metricKey] = id.split('\u0000');
    const x = running.find((r) => r.id === xid)!;
    for (const c of chunks([...m].map(([k, [n, sum]]) => [k, n, sum]))) {
      out.push(db.prepare(`INSERT INTO exp_conversions (experiment_id, iteration, metric_key, context_key, count, sum, first_at)
        SELECT x.experiment_id, x.iteration, ?, x.context_key, json_extract(j.value, '$[1]'), json_extract(j.value, '$[2]'), ?
        FROM json_each(?) j JOIN exp_exposures x ON x.experiment_id = ? AND x.iteration = ? AND x.context_key = json_extract(j.value, '$[0]') WHERE true
        ON CONFLICT (experiment_id, iteration, metric_key, context_key) DO UPDATE SET count = count + excluded.count, sum = sum + excluded.sum`)
        .bind(metricKey, now, JSON.stringify(c), x.id, x.iteration));
    }
  }
  return out;
}
