import type { Hono } from 'hono';
import type { Env } from '../env';
import { newClientSideId, newId, newMobileKey, newSdkKey, now, seal, sha256, unseal } from '../crypto';
import { approvalSettings, ldEnvironment, ldProject, page, storeColor, wantsInternal } from './ldshape';
import { applyJsonPatch, PatchOp } from '../semantic';
import { ValidationError } from '../compile';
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
    requireComments: !!e.require_comments,
    approvalSettings: approvalSettings(e.approval_settings),
  };
}

/** Creates an environment with fresh keys and default targeting for every existing flag. */
export interface EnvOptions { tags?: string[]; defaultTtl?: number; secureMode?: boolean; defaultTrackEvents?: boolean; requireComments?: boolean; confirmChanges?: boolean; critical?: boolean }

export async function createEnvironment(env: Env, projectId: string, key: string, name: string, color: string, order: number, o: EnvOptions = {}) {
  const id = newId();
  const sdkKey = newSdkKey();
  const mobileKey = newMobileKey();
  const t = now();
  const flags = await env.DB.prepare('SELECT id, kind, variations FROM flags WHERE project_id = ?').bind(projectId).all<any>();
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO environments (id, project_id, key, name, color, client_side_id, mobile_key, sdk_key_hint, sort_order, created_at,
        tags, default_ttl, secure_mode, default_track_events, require_comments, confirm_changes, critical)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(id, projectId, key, name, color, newClientSideId(), mobileKey, sdkKey.slice(-6), order, t,
        JSON.stringify(o.tags ?? []), o.defaultTtl ?? 0, o.secureMode ? 1 : 0, o.defaultTrackEvents ? 1 : 0, o.requireComments ? 1 : 0, o.confirmChanges ? 1 : 0, o.critical ? 1 : 0),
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

/** The current SDK key, for LaunchDarkly's environment shape. Only admins see it. */
async function apiKeyOf(c: C, envId: string): Promise<string> {
  if (!allowed(c, 'admin')) return '';
  const k = await c.env.DB.prepare("SELECT secret_enc FROM sdk_keys WHERE env_id = ? AND kind = 'sdk' AND expires_at IS NULL AND secret_enc IS NOT NULL ORDER BY created_at DESC")
    .bind(envId).first<any>();
  return (k && (await unseal(c.env.SESSION_SECRET, k.secret_enc))) ?? '';
}

async function ldEnvOut(c: C, p: any, e: any) {
  return ldEnvironment(e, p.key, await apiKeyOf(c, e.id));
}

/** Body as plain fields, or JSON Patch ops (`[ops]` or `{ patch }`) against `doc`. */
function patched(doc: any, raw: any): any {
  const ops: PatchOp[] | null = Array.isArray(raw) ? raw : Array.isArray(raw?.patch) ? raw.patch : null;
  return ops ? applyJsonPatch(doc, ops) : { ...doc, ...raw };
}

const envFields = (b: any): EnvOptions => ({
  tags: Array.isArray(b.tags) ? b.tags.map(String) : undefined, defaultTtl: b.defaultTtl, secureMode: b.secureMode,
  defaultTrackEvents: b.defaultTrackEvents, requireComments: b.requireComments, confirmChanges: b.confirmChanges, critical: b.critical,
});

export function registerProjectRoutes(app: Hono<AppEnv>) {
  app.get('/api/v2/projects', async (c) => {
    const [projects, envs] = await c.env.DB.batch([
      c.env.DB.prepare('SELECT * FROM projects ORDER BY created_at'),
      c.env.DB.prepare('SELECT * FROM environments ORDER BY sort_order, created_at'),
    ]);
    if (wantsInternal(c as C)) return c.json({
      items: (projects.results as any[]).map((p) => ({
        key: p.key, name: p.name,
        environments: (envs.results as any[]).filter((e) => e.project_id === p.id).map(envJson),
      })),
    });
    const expand = (c.req.query('expand') ?? '').includes('environments');
    const items = (projects.results as any[]).map((p) => ldProject(p, expand ? (envs.results as any[]).filter((e) => e.project_id === p.id) : undefined));
    return c.json(page(c, items, '/api/v2/projects'));
  });

  app.get('/api/v2/projects/:p', async (c) => {
    const p = await projectByKey(c.env, c.req.param('p')!);
    if (!p) return apiError(c as C, 404, 'Project not found');
    const envs = await c.env.DB.prepare('SELECT * FROM environments WHERE project_id = ? ORDER BY sort_order, created_at').bind(p.id).all<any>();
    const keys: Record<string, string> = {};
    for (const e of envs.results) keys[e.key] = await apiKeyOf(c as C, e.id);
    return c.json(ldProject(p, envs.results, keys));
  });

  app.get('/api/v2/projects/:p/environments', async (c) => {
    const p = await projectByKey(c.env, c.req.param('p')!);
    if (!p) return apiError(c as C, 404, 'Project not found');
    const envs = await c.env.DB.prepare('SELECT * FROM environments WHERE project_id = ? ORDER BY sort_order, created_at').bind(p.id).all<any>();
    const items = [];
    for (const e of envs.results) items.push(await ldEnvOut(c as C, p, e));
    return c.json(page(c, items, `/api/v2/projects/${p.key}/environments`));
  });

  app.get('/api/v2/projects/:p/environments/:e', async (c) => {
    const p = await projectByKey(c.env, c.req.param('p')!);
    const e = p && await envByKey(c.env, p.id, c.req.param('e')!);
    if (!e) return apiError(c as C, 404, 'Environment not found');
    return c.json(await ldEnvOut(c as C, p, e));
  });

  app.post('/api/v2/projects', async (c) => {
    if (!allowed(c as C, 'admin')) return apiError(c as C, 403, 'Only admins can create projects');
    const b = await body<any>(c as C);
    if (!b || !KEY_RE.test(b.key ?? '')) return apiError(c as C, 400, 'Project key may use letters, numbers, dots, dashes and underscores');
    if (await projectByKey(c.env, b.key)) return apiError(c as C, 409, 'A project with this key already exists');
    // LaunchDarkly's shape may list the environments to create; otherwise Production and Test.
    const wanted: any[] = Array.isArray(b.environments) && b.environments.length ? b.environments
      : [{ key: 'production', name: 'Production', color: '16a34a' }, { key: 'test', name: 'Test', color: 'f59e0b' }];
    for (const e of wanted) if (!KEY_RE.test(e.key ?? '')) return apiError(c as C, 400, `Environment key ${e.key} may use letters, numbers, dots, dashes and underscores`);
    const id = newId();
    const cs = b.defaultClientSideAvailability ?? { usingEnvironmentId: !!b.includeInSnippetByDefault, usingMobileKey: true };
    await c.env.DB.batch([
      c.env.DB.prepare('INSERT INTO projects (id, key, name, created_at, tags, default_client_side) VALUES (?, ?, ?, ?, ?, ?)')
        .bind(id, b.key, b.name || b.key, now(), JSON.stringify(b.tags ?? []), JSON.stringify({ usingEnvironmentId: !!cs.usingEnvironmentId, usingMobileKey: cs.usingMobileKey !== false })),
      auditStmt(c.env, actorOf(c as C), id, null, 'project', b.key, 'create', '', undefined, { key: b.key, name: b.name }),
    ]);
    const created = [];
    for (const [i, e] of wanted.entries()) created.push(await createEnvironment(c.env, id, e.key, e.name || e.key, storeColor(e.color) ?? '#6366f1', i, envFields(e)));
    if (wantsInternal(c as C)) return c.json({
      key: b.key, name: b.name || b.key,
      environments: created.map((x) => envJson(x.row)),
      sdkKeys: Object.fromEntries(created.map((x) => [x.row.key, x.sdkKey])),
    }, 201);
    const p = await projectByKey(c.env, b.key);
    const rep = ldProject(p, created.map((x) => x.row), Object.fromEntries(created.map((x) => [x.row.key, x.sdkKey])));
    return c.json({ ...rep, environments: rep.environments!.items, sdkKeys: Object.fromEntries(created.map((x) => [x.row.key, x.sdkKey])) }, 201);
  });

  app.patch('/api/v2/projects/:p', async (c) => {
    if (!allowed(c as C, 'admin')) return apiError(c as C, 403, 'Only admins can change projects');
    const p = await projectByKey(c.env, c.req.param('p')!);
    if (!p) return apiError(c as C, 404, 'Project not found');
    const raw = await body<any>(c as C);
    let b: any;
    try { b = patched(ldProject(p), raw); } catch (e) {
      if (e instanceof ValidationError) return apiError(c as C, 400, e.message);
      throw e;
    }
    if (!b?.name) return apiError(c as C, 400, 'Name is required');
    const before = ldProject(p);
    const cs = JSON.stringify(before.includeInSnippetByDefault) !== JSON.stringify(b.includeInSnippetByDefault) && JSON.stringify(before.defaultClientSideAvailability) === JSON.stringify(b.defaultClientSideAvailability)
      ? { ...before.defaultClientSideAvailability, usingEnvironmentId: !!b.includeInSnippetByDefault } : b.defaultClientSideAvailability;
    const next = { ...p, name: b.name, tags: JSON.stringify(b.tags ?? []), default_client_side: JSON.stringify({ usingEnvironmentId: !!cs?.usingEnvironmentId, usingMobileKey: cs?.usingMobileKey !== false }) };
    await c.env.DB.batch([
      c.env.DB.prepare('UPDATE projects SET name = ?, tags = ?, default_client_side = ? WHERE id = ?').bind(next.name, next.tags, next.default_client_side, p.id),
      auditStmt(c.env, actorOf(c as C), p.id, null, 'project', p.key, 'update', '', before, ldProject(next)),
    ]);
    if (wantsInternal(c as C)) return c.json({ key: p.key, name: next.name });
    const envs = await c.env.DB.prepare('SELECT * FROM environments WHERE project_id = ? ORDER BY sort_order, created_at').bind(p.id).all<any>();
    const items = [];
    for (const e of envs.results) items.push(await ldEnvOut(c as C, p, e));
    return c.json({ ...ldProject(next), environments: items });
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
    const b = await body<any>(c as C);
    if (!b || !KEY_RE.test(b.key ?? '')) return apiError(c as C, 400, 'Environment key may use letters, numbers, dots, dashes and underscores');
    if (await envByKey(c.env, p.id, b.key)) return apiError(c as C, 409, 'An environment with this key already exists');
    const count = await c.env.DB.prepare('SELECT COUNT(*) AS n FROM environments WHERE project_id = ?').bind(p.id).first<{ n: number }>();
    const { row, sdkKey } = await createEnvironment(c.env, p.id, b.key, b.name || b.key, storeColor(b.color) ?? '#6366f1', count?.n ?? 0, envFields(b));
    await auditStmt(c.env, actorOf(c as C), p.id, row.id, 'environment', b.key, 'create', '', undefined, { key: b.key, name: row.name }).run();
    if (wantsInternal(c as C)) return c.json({ ...envJson(row), apiKey: sdkKey }, 201);
    return c.json(ldEnvironment(row, p.key, sdkKey), 201);
  });

  app.patch('/api/v2/projects/:p/environments/:e', async (c) => {
    if (!allowed(c as C, 'admin')) return apiError(c as C, 403, 'Only admins can change environments');
    const p = await projectByKey(c.env, c.req.param('p')!);
    const e = p && await envByKey(c.env, p.id, c.req.param('e')!);
    if (!e) return apiError(c as C, 404, 'Environment not found');
    const raw = await body<any>(c as C);
    if (!raw) return apiError(c as C, 400, 'Send JSON');
    let b: any;
    try { b = patched(ldEnvironment(e, p.key), raw); } catch (x) {
      if (x instanceof ValidationError) return apiError(c as C, 400, x.message);
      throw x;
    }
    const color = raw.color && !Array.isArray(raw) && !raw.patch ? (storeColor(raw.color) ?? raw.color) : (storeColor(b.color) ?? e.color);
    const flag = (v: unknown, cur: number) => (typeof v === 'boolean' ? (v ? 1 : 0) : cur);
    const next = {
      name: b.name ?? e.name, color, secure_mode: flag(b.secureMode, e.secure_mode), tags: JSON.stringify(Array.isArray(b.tags) ? b.tags : JSON.parse(e.tags ?? '[]')),
      default_ttl: Number.isFinite(b.defaultTtl) ? b.defaultTtl : e.default_ttl, default_track_events: flag(b.defaultTrackEvents, e.default_track_events),
      require_comments: flag(b.requireComments, e.require_comments), confirm_changes: flag(b.confirmChanges, e.confirm_changes), critical: flag(b.critical, e.critical),
      approval_settings: b.approvalSettings ? JSON.stringify({
        required: !!b.approvalSettings.required, minNumApprovals: Math.max(1, Math.min(10, Number(b.approvalSettings.minNumApprovals ?? 1) || 1)),
        canReviewOwnRequest: !!b.approvalSettings.canReviewOwnRequest, canApplyDeclinedChanges: b.approvalSettings.canApplyDeclinedChanges !== false,
        requiredApprovalTags: Array.isArray(b.approvalSettings.requiredApprovalTags) ? b.approvalSettings.requiredApprovalTags.map(String) : [],
      }) : e.approval_settings,
    };
    await c.env.DB.batch([
      c.env.DB.prepare(`UPDATE environments SET name = ?, color = ?, secure_mode = ?, tags = ?, default_ttl = ?, default_track_events = ?, require_comments = ?,
          confirm_changes = ?, critical = ?, approval_settings = ? WHERE id = ?`)
        .bind(next.name, next.color, next.secure_mode, next.tags, next.default_ttl, next.default_track_events, next.require_comments, next.confirm_changes, next.critical, next.approval_settings ?? null, e.id),
      auditStmt(c.env, actorOf(c as C), p.id, e.id, 'environment', e.key, 'update', '', ldEnvironment(e, p.key), ldEnvironment({ ...e, ...next }, p.key)),
    ]);
    return c.json(wantsInternal(c as C) ? envJson({ ...e, ...next }) : await ldEnvOut(c as C, p, { ...e, ...next }));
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
