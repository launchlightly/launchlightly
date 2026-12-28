// Flag statuses in LaunchDarkly's shape: new, active, launched or inactive per environment,
// from the evaluation counts SDKs report.
import type { Hono } from 'hono';
import type { Env } from '../env';
import { apiError, AppEnv, C, envByKey, projectByKey } from '../api/util';

const WEEK_HOURS = 24 * 7;
const link = (href: string) => ({ href, type: 'application/json' });

interface Status { name: 'new' | 'active' | 'launched' | 'inactive'; lastRequested?: string; default?: unknown }

async function statuses(env: Env, projectId: string, envId: string, flagKey?: string): Promise<Map<string, Status>> {
  const nowHour = Math.floor(Date.now() / 3600000);
  const flags = await env.DB.prepare(`SELECT key, created_at FROM flags WHERE project_id = ? AND archived = 0 ${flagKey ? 'AND key = ?' : ''}`)
    .bind(...(flagKey ? [projectId, flagKey] : [projectId])).all<any>();
  const ever = await env.DB.prepare(`SELECT flag_key, MAX(hour) AS last FROM eval_counts WHERE env_id = ? ${flagKey ? 'AND flag_key = ?' : ''} GROUP BY flag_key`)
    .bind(...(flagKey ? [envId, flagKey] : [envId])).all<any>();
  const recent = await env.DB.prepare(`SELECT flag_key, variation FROM eval_counts WHERE env_id = ? AND hour > ? AND variation >= 0 ${flagKey ? 'AND flag_key = ?' : ''}
    GROUP BY flag_key, variation`).bind(...(flagKey ? [envId, nowHour - WEEK_HOURS, flagKey] : [envId, nowHour - WEEK_HOURS])).all<any>();
  const last = new Map(ever.results.map((r: any) => [r.flag_key, r.last as number]));
  const vars = new Map<string, Set<number>>();
  for (const r of recent.results as any[]) { if (!vars.has(r.flag_key)) vars.set(r.flag_key, new Set()); vars.get(r.flag_key)!.add(r.variation); }
  const out = new Map<string, Status>();
  for (const f of flags.results as any[]) {
    const l = last.get(f.key);
    const lastRequested = l !== undefined ? new Date(l * 3600000).toISOString() : undefined;
    let name: Status['name'];
    if (l === undefined) name = Date.now() - f.created_at < WEEK_HOURS * 3600000 ? 'new' : 'inactive';
    else if (l <= nowHour - WEEK_HOURS) name = 'inactive';
    else name = (vars.get(f.key)?.size ?? 0) <= 1 ? 'launched' : 'active';
    out.set(f.key, { name, ...(lastRequested ? { lastRequested } : {}) });
  }
  return out;
}

export function registerStatusRoutes(app: Hono<AppEnv>) {
  app.get('/api/v2/flag-statuses/:p/:e', async (c) => {
    const p = await projectByKey(c.env, c.req.param('p') ?? '');
    const e = p && await envByKey(c.env, p.id, c.req.param('e') ?? '');
    if (!p || !e) return apiError(c as C, 404, 'Project or environment not found');
    const s = await statuses(c.env, p.id, e.id);
    return c.json({
      _links: { self: link(`/api/v2/flag-statuses/${p.key}/${e.key}`) },
      items: [...s].map(([key, v]) => ({ ...v, key, _links: { parent: link(`/api/v2/flags/${p.key}/${key}`), self: link(`/api/v2/flag-statuses/${p.key}/${e.key}/${key}`) } })),
    });
  });
  app.get('/api/v2/flag-statuses/:p/:e/:f', async (c) => {
    const p = await projectByKey(c.env, c.req.param('p') ?? '');
    const e = p && await envByKey(c.env, p.id, c.req.param('e') ?? '');
    if (!p || !e) return apiError(c as C, 404, 'Project or environment not found');
    const s = (await statuses(c.env, p.id, e.id, c.req.param('f'))).get(c.req.param('f'));
    if (!s) return apiError(c as C, 404, 'Flag not found');
    return c.json({ ...s, _links: { parent: link(`/api/v2/flags/${p.key}/${c.req.param('f')}`), self: link(`/api/v2/flag-statuses/${p.key}/${e.key}/${c.req.param('f')}`) } });
  });
  // Across environments, plus LaunchLightly's own hint: a temporary flag that is launched or
  // inactive everywhere is ready to remove from code and archive.
  app.get('/api/v2/flag-status/:p/:f', async (c) => {
    const p = await projectByKey(c.env, c.req.param('p') ?? '');
    if (!p) return apiError(c as C, 404, 'Project not found');
    const f = await c.env.DB.prepare('SELECT key, temporary FROM flags WHERE project_id = ? AND key = ?').bind(p.id, c.req.param('f')).first<any>();
    if (!f) return apiError(c as C, 404, 'Flag not found');
    const envs = await c.env.DB.prepare('SELECT id, key, name FROM environments WHERE project_id = ?').bind(p.id).all<any>();
    const environments: Record<string, any> = {};
    for (const e of envs.results as any[]) {
      const s = (await statuses(c.env, p.id, e.id, f.key)).get(f.key)!;
      environments[e.key] = { ...s, name: s.name, environmentName: e.name };
    }
    const all = Object.values(environments).map((s: any) => s.name);
    return c.json({ key: f.key, environments, readyToArchive: !!f.temporary && all.length > 0 && all.every((n) => n === 'launched' || n === 'inactive') && all.includes('launched'),
      _links: { self: link(`/api/v2/flag-status/${p.key}/${f.key}`) } });
  });
}
