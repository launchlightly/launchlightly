import type { Hono } from 'hono';
import type { Env } from '../env';
import { newClientSideId, newId, newMobileKey, newSdkKey, now, seal, sha256 } from '../crypto';
import { defaultEnvConfig } from '../compile';
import { hubFor } from '../sdk/stream';
import { forgetKey, invalidateKeyHash } from '../sdk/keys';
import { actorOf, allowed, apiError, AppEnv, auditStmt, body, C, envByKey, KEY_RE, projectByKey } from './util';

export function envJson(e: any) {
  return {
    _id: e.client_side_id, // LaunchDarkly calls the client-side ID `_id` on environments
    key: e.key,
    name: e.name,
    color: e.color,
    clientSideId: e.client_side_id,
    mobileKey: e.mobile_key,
    sdkKeyHint: e.sdk_key_hint,
    secureMode: !!e.secure_mode,
    version: e.version,
  };
}

/** Creates an environment with fresh keys and default targeting for every existing flag. */
export async function createEnvironment(env: Env, projectId: string, key: string, name: string, color: string, order: number) {
  const id = newId();
  const sdkKey = newSdkKey();
  const mobileKey = newMobileKey();
  const t = now();
  const flags = await env.DB.prepare('SELECT id, kind, variations FROM flags WHERE project_id = ?').bind(projectId).all<any>();
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO environments (id, project_id, key, name, color, client_side_id, mobile_key, sdk_key_hint, sort_order, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(id, projectId, key, name, color, newClientSideId(), mobileKey, sdkKey.slice(-6), order, t),
    env.DB.prepare('INSERT INTO sdk_keys (hash, env_id, kind, created_at, secret_enc) VALUES (?, ?, ?, ?, ?)')
      .bind(await sha256(sdkKey), id, 'sdk', t, await seal(env.SESSION_SECRET, sdkKey)),
    env.DB.prepare('INSERT INTO sdk_keys (hash, env_id, kind, created_at) VALUES (?, ?, ?, ?)').bind(await sha256(mobileKey), id, 'mobile', t),
    ...flags.results.map((f) => env.DB.prepare('INSERT INTO flag_envs (flag_id, env_id, config, version, updated_at) VALUES (?, ?, ?, 0, ?)')
      .bind(f.id, id, JSON.stringify(defaultEnvConfig(f.kind, JSON.parse(f.variations).length)), t)),
  ]);
  await hubFor(env, id).reload(id);
  const row = await env.DB.prepare('SELECT * FROM environments WHERE id = ?').bind(id).first<any>();
  return { row, sdkKey };
}

async function removeEnvironment(env: Env, e: any) {
  const keys = await env.DB.prepare('SELECT hash FROM sdk_keys WHERE env_id = ?').bind(e.id).all<any>();
  await env.DB.prepare('DELETE FROM environments WHERE id = ?').bind(e.id).run();
  for (const k of keys.results) await invalidateKeyHash(env, k.hash);
  forgetKey(`cid:${e.client_side_id}`);
  await env.FLAGS_KV.delete(`cid:${e.client_side_id}`);
  await hubFor(env, e.id).shutdown(e.client_side_id);
}

export function registerProjectRoutes(app: Hono<AppEnv>) {
  app.get('/api/v2/projects', async (c) => {
    const [projects, envs] = await c.env.DB.batch([
      c.env.DB.prepare('SELECT * FROM projects ORDER BY created_at'),
      c.env.DB.prepare('SELECT * FROM environments ORDER BY sort_order, created_at'),
    ]);
    return c.json({
      items: (projects.results as any[]).map((p) => ({
        key: p.key, name: p.name,
        environments: (envs.results as any[]).filter((e) => e.project_id === p.id).map(envJson),
      })),
    });
  });

  app.post('/api/v2/projects', async (c) => {
    if (!allowed(c as C, 'admin')) return apiError(c as C, 403, 'Only admins can create projects');
    const b = await body<{ key: string; name: string }>(c as C);
    if (!b || !KEY_RE.test(b.key ?? '')) return apiError(c as C, 400, 'Project key may use letters, numbers, dots, dashes and underscores');
    if (await projectByKey(c.env, b.key)) return apiError(c as C, 409, 'A project with this key already exists');
    const id = newId();
    await c.env.DB.batch([
      c.env.DB.prepare('INSERT INTO projects (id, key, name, created_at) VALUES (?, ?, ?, ?)').bind(id, b.key, b.name || b.key, now()),
      auditStmt(c.env, actorOf(c as C), id, null, 'project', b.key, 'create', '', undefined, { key: b.key, name: b.name }),
    ]);
    const prod = await createEnvironment(c.env, id, 'production', 'Production', '#16a34a', 0);
    const test = await createEnvironment(c.env, id, 'test', 'Test', '#f59e0b', 1);
    return c.json({
      key: b.key, name: b.name || b.key,
      environments: [envJson(prod.row), envJson(test.row)],
      sdkKeys: { production: prod.sdkKey, test: test.sdkKey },
    }, 201);
  });

  app.patch('/api/v2/projects/:p', async (c) => {
    if (!allowed(c as C, 'admin')) return apiError(c as C, 403, 'Only admins can change projects');
    const p = await projectByKey(c.env, c.req.param('p')!);
    if (!p) return apiError(c as C, 404, 'Project not found');
    const b = await body<{ name: string }>(c as C);
    if (!b?.name) return apiError(c as C, 400, 'Name is required');
    await c.env.DB.batch([
      c.env.DB.prepare('UPDATE projects SET name = ? WHERE id = ?').bind(b.name, p.id),
      auditStmt(c.env, actorOf(c as C), p.id, null, 'project', p.key, 'update', '', { name: p.name }, { name: b.name }),
    ]);
    return c.json({ key: p.key, name: b.name });
  });

  app.delete('/api/v2/projects/:p', async (c) => {
    if (!allowed(c as C, 'admin')) return apiError(c as C, 403, 'Only admins can delete projects');
    const p = await projectByKey(c.env, c.req.param('p')!);
    if (!p) return apiError(c as C, 404, 'Project not found');
    const envs = await c.env.DB.prepare('SELECT * FROM environments WHERE project_id = ?').bind(p.id).all<any>();
    for (const e of envs.results) await removeEnvironment(c.env, e);
    await c.env.DB.batch([
      c.env.DB.prepare('DELETE FROM projects WHERE id = ?').bind(p.id),
      auditStmt(c.env, actorOf(c as C), null, null, 'project', p.key, 'delete', '', { key: p.key, name: p.name }, null),
    ]);
    return c.body(null, 204);
  });

  app.post('/api/v2/projects/:p/environments', async (c) => {
    if (!allowed(c as C, 'admin')) return apiError(c as C, 403, 'Only admins can create environments');
    const p = await projectByKey(c.env, c.req.param('p')!);
    if (!p) return apiError(c as C, 404, 'Project not found');
    const b = await body<{ key: string; name: string; color?: string }>(c as C);
    if (!b || !KEY_RE.test(b.key ?? '')) return apiError(c as C, 400, 'Environment key may use letters, numbers, dots, dashes and underscores');
    if (await envByKey(c.env, p.id, b.key)) return apiError(c as C, 409, 'An environment with this key already exists');
    const count = await c.env.DB.prepare('SELECT COUNT(*) AS n FROM environments WHERE project_id = ?').bind(p.id).first<{ n: number }>();
    const { row, sdkKey } = await createEnvironment(c.env, p.id, b.key, b.name || b.key, b.color || '#6366f1', count?.n ?? 0);
    await auditStmt(c.env, actorOf(c as C), p.id, row.id, 'environment', b.key, 'create', '', undefined, { key: b.key, name: row.name }).run();
    return c.json({ ...envJson(row), apiKey: sdkKey }, 201);
  });

  app.patch('/api/v2/projects/:p/environments/:e', async (c) => {
    if (!allowed(c as C, 'admin')) return apiError(c as C, 403, 'Only admins can change environments');
    const p = await projectByKey(c.env, c.req.param('p')!);
    const e = p && await envByKey(c.env, p.id, c.req.param('e')!);
    if (!e) return apiError(c as C, 404, 'Environment not found');
    const b = await body<{ name?: string; color?: string; secureMode?: boolean }>(c as C);
    if (!b) return apiError(c as C, 400, 'Send JSON');
    const next = { name: b.name ?? e.name, color: b.color ?? e.color, secure_mode: b.secureMode === undefined ? e.secure_mode : b.secureMode ? 1 : 0 };
    await c.env.DB.batch([
      c.env.DB.prepare('UPDATE environments SET name = ?, color = ?, secure_mode = ? WHERE id = ?').bind(next.name, next.color, next.secure_mode, e.id),
      auditStmt(c.env, actorOf(c as C), p.id, e.id, 'environment', e.key, 'update', '',
        { name: e.name, color: e.color, secureMode: !!e.secure_mode }, { name: next.name, color: next.color, secureMode: !!next.secure_mode }),
    ]);
    return c.json(envJson({ ...e, ...next }));
  });

  app.delete('/api/v2/projects/:p/environments/:e', async (c) => {
    if (!allowed(c as C, 'admin')) return apiError(c as C, 403, 'Only admins can delete environments');
    const p = await projectByKey(c.env, c.req.param('p')!);
    const e = p && await envByKey(c.env, p.id, c.req.param('e')!);
    if (!e) return apiError(c as C, 404, 'Environment not found');
    await removeEnvironment(c.env, e);
    await auditStmt(c.env, actorOf(c as C), p.id, null, 'environment', e.key, 'delete', '', { key: e.key, name: e.name }, null).run();
    return c.body(null, 204);
  });

  // Rotate the SDK key. The old key keeps working for `expireOldInHours` (0 = stops now).
  app.post('/api/v2/projects/:p/environments/:e/apiKey', async (c) => {
    if (!allowed(c as C, 'admin')) return apiError(c as C, 403, 'Only admins can rotate keys');
    const p = await projectByKey(c.env, c.req.param('p')!);
    const e = p && await envByKey(c.env, p.id, c.req.param('e')!);
    if (!e) return apiError(c as C, 404, 'Environment not found');
    const b = (await body<{ expireOldInHours?: number }>(c as C)) ?? {};
    const hours = Math.max(0, Math.min(24 * 30, Number(b.expireOldInHours ?? 0)));
    const old = await c.env.DB.prepare("SELECT hash FROM sdk_keys WHERE env_id = ? AND kind = 'sdk' AND expires_at IS NULL").bind(e.id).all<any>();
    const sdkKey = newSdkKey();
    const t = now();
    await c.env.DB.batch([
      ...old.results.map((k) => hours === 0
        ? c.env.DB.prepare('DELETE FROM sdk_keys WHERE hash = ?').bind(k.hash)
        : c.env.DB.prepare('UPDATE sdk_keys SET expires_at = ? WHERE hash = ?').bind(t + hours * 3600_000, k.hash)),
      c.env.DB.prepare('INSERT INTO sdk_keys (hash, env_id, kind, created_at, secret_enc) VALUES (?, ?, ?, ?, ?)')
        .bind(await sha256(sdkKey), e.id, 'sdk', t, await seal(c.env.SESSION_SECRET, sdkKey)),
      c.env.DB.prepare('UPDATE environments SET sdk_key_hint = ? WHERE id = ?').bind(sdkKey.slice(-6), e.id),
      auditStmt(c.env, actorOf(c as C), p.id, e.id, 'environment', e.key, 'rotate-sdk-key', '', undefined, { oldKeyExpiresInHours: hours }),
    ]);
    for (const k of old.results) await invalidateKeyHash(c.env, k.hash);
    return c.json({ apiKey: sdkKey, oldKeyExpiresInHours: hours });
  });

  app.post('/api/v2/projects/:p/environments/:e/mobileKey', async (c) => {
    if (!allowed(c as C, 'admin')) return apiError(c as C, 403, 'Only admins can rotate keys');
    const p = await projectByKey(c.env, c.req.param('p')!);
    const e = p && await envByKey(c.env, p.id, c.req.param('e')!);
    if (!e) return apiError(c as C, 404, 'Environment not found');
    const old = await c.env.DB.prepare("SELECT hash FROM sdk_keys WHERE env_id = ? AND kind = 'mobile'").bind(e.id).all<any>();
    const mobileKey = newMobileKey();
    await c.env.DB.batch([
      c.env.DB.prepare("DELETE FROM sdk_keys WHERE env_id = ? AND kind = 'mobile'").bind(e.id),
      c.env.DB.prepare('INSERT INTO sdk_keys (hash, env_id, kind, created_at) VALUES (?, ?, ?, ?)').bind(await sha256(mobileKey), e.id, 'mobile', now()),
      c.env.DB.prepare('UPDATE environments SET mobile_key = ? WHERE id = ?').bind(mobileKey, e.id),
      auditStmt(c.env, actorOf(c as C), p.id, e.id, 'environment', e.key, 'rotate-mobile-key', '', undefined, undefined),
    ]);
    for (const k of old.results) await invalidateKeyHash(c.env, k.hash);
    return c.json({ mobileKey });
  });
}
