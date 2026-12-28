// Holdouts: a share of contexts kept out of every experiment that uses the holdout. Each
// holdout is backed by a flag (holdout-<key>) whose rollout decides who is held out;
// experiments add that flag as a prerequisite while they run.
import type { Hono } from 'hono';
import type { Env } from '../env';
import { newId, now } from '../crypto';
import { defaultEnvConfig } from '../compile';
import { hubFor } from '../sdk/stream';
import { actorOf, apiError, AppEnv, auditStmt, body, C, envByKey, KEY_RE, allowed, projectByKey } from '../api/util';

const link = (href: string) => ({ href, type: 'application/json' });

function holdoutCfg(h: { amount: number; randomization_unit: string; status: string }, seed: number) {
  const held = Math.round(h.amount * 1000);
  return {
    ...defaultEnvConfig('string', 2, 1, 1),
    on: h.status === 'enabled',
    fallthrough: { rollout: { kind: 'rollout', seed, contextKind: h.randomization_unit, bucketBy: 'key', variations: [{ variation: 0, weight: held }, { variation: 1, weight: 100000 - held }] } },
  };
}

async function holdoutJson(env: Env, h: any, projectKey: string, envKey: string) {
  const xs = await env.DB.prepare('SELECT key, name, status FROM experiments WHERE env_id = ? AND holdout_key = ?').bind(h.env_id, h.key).all<any>();
  return {
    _id: h.id, key: h.key, name: h.name, description: h.description, status: h.status, holdoutAmount: String(h.amount),
    randomizationUnit: h.randomization_unit, flagKey: h.flag_key, createdAt: h.created_at, updatedAt: h.updated_at,
    experiments: xs.results.map((x: any) => ({ key: x.key, name: x.name, status: x.status })),
    _links: { self: link(`/api/v2/projects/${projectKey}/environments/${envKey}/holdouts/${h.key}`) },
  };
}

export function registerHoldoutRoutes(app: Hono<AppEnv>) {
  const base = '/api/v2/projects/:p/environments/:e/holdouts';
  async function scope(c: C) {
    const p = await projectByKey(c.env, c.req.param('p') ?? '');
    const e = p && await envByKey(c.env, p.id, c.req.param('e') ?? '');
    return p && e ? { p, e } : null;
  }
  app.get(base, async (c) => {
    const s = await scope(c as C);
    if (!s) return apiError(c as C, 404, 'Project or environment not found');
    const rows = await c.env.DB.prepare('SELECT * FROM holdouts WHERE env_id = ? ORDER BY created_at').bind(s.e.id).all<any>();
    return c.json({ items: await Promise.all(rows.results.map((h) => holdoutJson(c.env, h, s.p.key, s.e.key))), totalCount: rows.results.length });
  });
  app.get(`${base}/:key`, async (c) => {
    const s = await scope(c as C);
    const h = s && await c.env.DB.prepare('SELECT * FROM holdouts WHERE env_id = ? AND (key = ? OR id = ?)').bind(s.e.id, c.req.param('key'), c.req.param('key')).first<any>();
    return h ? c.json(await holdoutJson(c.env, h, s!.p.key, s!.e.key)) : apiError(c as C, 404, 'Holdout not found');
  });
  app.post(base, async (c) => {
    if (!allowed(c as C, 'writer')) return apiError(c as C, 403, 'Readers cannot create holdouts');
    const s = await scope(c as C);
    if (!s) return apiError(c as C, 404, 'Project or environment not found');
    const b = await body<any>(c as C);
    if (!b || !KEY_RE.test(b.key ?? '')) return apiError(c as C, 400, 'Holdout key may use letters, numbers, dots, dashes and underscores');
    const amount = Number(b.holdoutamount ?? b.holdoutAmount);
    if (!(amount > 0 && amount <= 50)) return apiError(c as C, 400, 'holdoutamount must be a percentage above 0 and at most 50');
    if (await c.env.DB.prepare('SELECT 1 FROM holdouts WHERE env_id = ? AND key = ?').bind(s.e.id, b.key).first()) return apiError(c as C, 409, 'A holdout with this key already exists');
    const flagKey = `holdout-${b.key}`;
    if (await c.env.DB.prepare('SELECT 1 FROM flags WHERE project_id = ? AND key = ?').bind(s.p.id, flagKey).first()) return apiError(c as C, 409, `Flag ${flagKey} already exists`);
    const t = now();
    const h = { id: newId(), env_id: s.e.id, key: b.key, name: b.name || b.key, description: b.description ?? '', amount, randomization_unit: b.randomizationunit ?? b.randomizationUnit ?? 'user',
      flag_key: flagKey, status: 'enabled', created_at: t, updated_at: t };
    // The deciding flag: variation 0 = held out, 1 = included. Off (serving "included") outside this environment.
    const flagId = newId();
    const envs = await c.env.DB.prepare('SELECT id FROM environments WHERE project_id = ?').bind(s.p.id).all<any>();
    const off = defaultEnvConfig('string', 2, 1, 1);
    await c.env.DB.batch([
      c.env.DB.prepare(`INSERT INTO flags (id, project_id, key, name, description, kind, variations, tags, temporary, client_side, salt, archived, created_at, updated_at, custom_properties, deprecated, default_on, default_off, version)
        VALUES (?, ?, ?, ?, ?, 'string', ?, '["holdout"]', 0, '{"usingEnvironmentId":false,"usingMobileKey":false}', ?, 0, ?, ?, '{}', 0, 1, 1, 1)`)
        .bind(flagId, s.p.id, flagKey, `Holdout: ${h.name}`, `Decides who is in holdout ${h.key} in this environment. Managed by LaunchLightly.`,
          JSON.stringify([{ value: 'holdout', name: 'Held out' }, { value: 'included', name: 'Included' }]), crypto.randomUUID().replace(/-/g, ''), t, t),
      ...envs.results.map((e) => c.env.DB.prepare('INSERT INTO flag_envs (flag_id, env_id, config, version, updated_at) VALUES (?, ?, ?, 0, ?)').bind(flagId, e.id, JSON.stringify(off), t)),
      c.env.DB.prepare(`INSERT INTO holdouts (${Object.keys(h).join(', ')}) VALUES (${Object.keys(h).map(() => '?').join(', ')})`).bind(...Object.values(h)),
      auditStmt(c.env, actorOf(c as C), s.p.id, s.e.id, 'holdout', h.key, 'create', '', undefined, { amount, flagKey }),
    ]);
    await Promise.all(envs.results.map((e) => hubFor(c.env, e.id).refreshFlag(e.id, flagKey)));
    const res = await hubFor(c.env, s.e.id).updateFlagEnv(s.e.id, flagKey, holdoutCfg(h, Math.floor(Math.random() * 2 ** 31)), null, actorOf(c as C), `Holdout ${h.key} created`, 'create-holdout');
    if (!res.ok) return apiError(c as C, (res as any).status, (res as any).error);
    return c.json(await holdoutJson(c.env, h, s.p.key, s.e.key), 201);
  });
  // { name?, description? } or { instructions: [{ kind: updateName | updateDescription | endHoldout, value? }] }
  app.patch(`${base}/:key`, async (c) => {
    if (!allowed(c as C, 'writer')) return apiError(c as C, 403, 'Readers cannot change holdouts');
    const s = await scope(c as C);
    const h = s && await c.env.DB.prepare('SELECT * FROM holdouts WHERE env_id = ? AND (key = ? OR id = ?)').bind(s.e.id, c.req.param('key'), c.req.param('key')).first<any>();
    if (!s || !h) return apiError(c as C, 404, 'Holdout not found');
    const b = (await body<any>(c as C)) ?? {};
    const next = { ...h };
    for (const i of b.instructions ?? []) {
      if (i.kind === 'updateName') next.name = String(i.value ?? h.name);
      else if (i.kind === 'updateDescription') next.description = String(i.value ?? '');
      else if (i.kind === 'endHoldout') next.status = 'ended';
      else return apiError(c as C, 400, `Unknown instruction ${i.kind}`);
    }
    if (typeof b.name === 'string') next.name = b.name;
    if (typeof b.description === 'string') next.description = b.description;
    if (next.status === 'ended' && h.status !== 'ended') {
      const running = await c.env.DB.prepare("SELECT key FROM experiments WHERE env_id = ? AND holdout_key = ? AND status = 'running'").bind(s.e.id, h.key).first<any>();
      if (running) return apiError(c as C, 400, `Stop experiment ${running.key} before ending its holdout`);
      // Off serves "included", so nobody is held out any more.
      const fe = await c.env.DB.prepare('SELECT fe.config FROM flag_envs fe JOIN flags f ON f.id = fe.flag_id WHERE f.project_id = ? AND f.key = ? AND fe.env_id = ?').bind(s.p.id, h.flag_key, s.e.id).first<any>();
      if (fe) await hubFor(c.env, s.e.id).updateFlagEnv(s.e.id, h.flag_key, { ...JSON.parse(fe.config), on: false }, null, actorOf(c as C), `Holdout ${h.key} ended`, 'end-holdout');
    }
    next.updated_at = now();
    await c.env.DB.batch([
      c.env.DB.prepare('UPDATE holdouts SET name = ?, description = ?, status = ?, updated_at = ? WHERE id = ?').bind(next.name, next.description, next.status, next.updated_at, h.id),
      auditStmt(c.env, actorOf(c as C), s.p.id, s.e.id, 'holdout', h.key, 'update', b.comment ?? '', { name: h.name, status: h.status }, { name: next.name, status: next.status }),
    ]);
    return c.json(await holdoutJson(c.env, next, s.p.key, s.e.key));
  });
}
