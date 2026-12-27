// Migration flags: the SDKs' migration API sends `migration_op` events with what each read or
// write invoked, its errors, latency and consistency checks. They are summed per hour so the
// dashboard can show whether the new system is ready for the next stage.
import type { Hono } from 'hono';
import type { Env } from '../env';
import { apiError, AppEnv, C, envByKey, projectByKey } from '../api/util';

export async function recordMigrationOps(env: Env, envId: string, body: unknown): Promise<void> {
  const events = Array.isArray(body) ? body : [];
  const agg = new Map<string, number[]>(); // flag|hour|stage|op -> counters
  for (const e of events as any[]) {
    if (e?.kind !== 'migration_op' || !e.evaluation?.key) continue;
    const op = e.operation === 'write' ? 'write' : 'read';
    const stage = String(e.evaluation.value ?? 'off');
    const hour = Math.floor((e.creationDate ?? Date.now()) / 3600000);
    const k = `${e.evaluation.key}\u0000${hour}\u0000${stage}\u0000${op}`;
    const c = agg.get(k) ?? new Array(12).fill(0);
    c[0]++;
    for (const m of e.measurements ?? []) {
      if (m.key === 'invoked') { if (m.values?.old) c[1]++; if (m.values?.new) c[2]++; }
      if (m.key === 'error') { if (m.values?.old) c[3]++; if (m.values?.new) c[4]++; }
      if (m.key === 'latency_ms') {
        if (typeof m.values?.old === 'number') { c[5] += m.values.old; c[6]++; }
        if (typeof m.values?.new === 'number') { c[7] += m.values.new; c[8]++; }
      }
      if (m.key === 'consistent') { c[9]++; if (m.value === false) c[10]++; }
    }
    agg.set(k, c);
  }
  if (!agg.size) return;
  const stmts = [...agg].map(([k, c]) => {
    const [flag, hour, stage, op] = k.split('\u0000');
    return env.DB.prepare(`INSERT INTO migration_stats (env_id, flag_key, hour, stage, operation, count, old_invoked, new_invoked, old_errors, new_errors,
        old_latency_sum, old_latency_n, new_latency_sum, new_latency_n, checks, inconsistent) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (env_id, flag_key, hour, stage, operation) DO UPDATE SET count = count + excluded.count, old_invoked = old_invoked + excluded.old_invoked,
        new_invoked = new_invoked + excluded.new_invoked, old_errors = old_errors + excluded.old_errors, new_errors = new_errors + excluded.new_errors,
        old_latency_sum = old_latency_sum + excluded.old_latency_sum, old_latency_n = old_latency_n + excluded.old_latency_n,
        new_latency_sum = new_latency_sum + excluded.new_latency_sum, new_latency_n = new_latency_n + excluded.new_latency_n,
        checks = checks + excluded.checks, inconsistent = inconsistent + excluded.inconsistent`)
      .bind(envId, flag, Number(hour), stage, op, ...c.slice(0, 11));
  });
  for (let i = 0; i < stmts.length; i += 50) await env.DB.batch(stmts.slice(i, i + 50));
}

export function registerMigrationRoutes(app: Hono<AppEnv>) {
  // Per stage and operation over the last `hours` (default 24): calls, which side ran, error
  // rates, average latency and the share of consistency checks that matched.
  app.get('/api/v2/projects/:p/flags/:f/environments/:e/migration-metrics', async (c) => {
    const p = await projectByKey(c.env, c.req.param('p') ?? '');
    const e = p && await envByKey(c.env, p.id, c.req.param('e') ?? '');
    if (!p || !e) return apiError(c as C, 404, 'Project or environment not found');
    const f = await c.env.DB.prepare('SELECT migration_settings FROM flags WHERE project_id = ? AND key = ?').bind(p.id, c.req.param('f')).first<any>();
    if (!f) return apiError(c as C, 404, 'Flag not found');
    if (!f.migration_settings) return apiError(c as C, 400, 'This is not a migration flag');
    const hours = Math.min(24 * 30, Math.max(1, Number(c.req.query('hours') ?? 24)));
    const since = Math.floor(Date.now() / 3600000) - hours + 1;
    const rows = await c.env.DB.prepare(`SELECT stage, operation, SUM(count) AS count, SUM(old_invoked) AS old_invoked, SUM(new_invoked) AS new_invoked,
        SUM(old_errors) AS old_errors, SUM(new_errors) AS new_errors, SUM(old_latency_sum) AS ols, SUM(old_latency_n) AS oln,
        SUM(new_latency_sum) AS nls, SUM(new_latency_n) AS nln, SUM(checks) AS checks, SUM(inconsistent) AS inconsistent
      FROM migration_stats WHERE env_id = ? AND flag_key = ? AND hour >= ? GROUP BY stage, operation ORDER BY stage, operation`)
      .bind(e.id, c.req.param('f'), since).all<any>();
    const rate = (n: number, d: number) => (d ? n / d : null);
    return c.json({
      flagKey: c.req.param('f'), environmentKey: e.key, hours, migrationSettings: JSON.parse(f.migration_settings),
      items: rows.results.map((r) => ({
        stage: r.stage, operation: r.operation, count: r.count,
        invoked: { old: r.old_invoked, new: r.new_invoked },
        errors: { old: r.old_errors, new: r.new_errors },
        errorRate: { old: rate(r.old_errors, r.old_invoked), new: rate(r.new_errors, r.new_invoked) },
        latencyMs: { old: r.oln ? r.ols / r.oln : null, new: r.nln ? r.nls / r.nln : null },
        consistency: { checks: r.checks, inconsistent: r.inconsistent, rate: rate(r.checks - r.inconsistent, r.checks) },
      })),
    });
  });
}
