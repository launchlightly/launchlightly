import type { Hono } from 'hono';
import { apiError, AppEnv, C, projectByKey } from './util';

export function registerAuditRoutes(app: Hono<AppEnv>) {
  // Newest first. Filters: project, env (key), kind, key, before (id for paging), limit (max 100).
  app.get('/api/v2/auditlog', async (c) => {
    const q = c.req.query();
    const where: string[] = [];
    const args: unknown[] = [];
    if (q.project) {
      const p = await projectByKey(c.env, q.project);
      if (!p) return apiError(c as C, 404, 'Project not found');
      where.push('a.project_id = ?'); args.push(p.id);
      if (q.env) { where.push('e.key = ?'); args.push(q.env); }
    }
    if (q.kind) { where.push('a.resource_kind = ?'); args.push(q.kind); }
    if (q.key) { where.push('a.resource_key = ?'); args.push(q.key); }
    if (q.before) { where.push('a.id < ?'); args.push(Number(q.before)); }
    const limit = Math.min(100, Math.max(1, Number(q.limit ?? 50)));
    const rows = await c.env.DB.prepare(
      `SELECT a.*, e.key AS env_key, e.name AS env_name FROM audit_log a LEFT JOIN environments e ON e.id = a.env_id
       ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY a.id DESC LIMIT ?`,
    ).bind(...args, limit).all<any>();
    return c.json({
      items: rows.results.map((r) => ({
        _id: r.id, date: r.at, actor: { id: r.actor_id, name: r.actor_name }, kind: r.resource_kind, key: r.resource_key,
        action: r.action, comment: r.comment, environment: r.env_key ? { key: r.env_key, name: r.env_name } : null,
        before: r.before ? JSON.parse(r.before) : null, after: r.after ? JSON.parse(r.after) : null,
      })),
    });
  });
}
