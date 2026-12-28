import type { Hono } from 'hono';
import { newId, now } from '../crypto';
import { defaultEnvConfig, FlagEnvConfig, FlagKind, validateVariations, ValidationError, Variation } from '../compile';
import { hubFor } from '../sdk/stream';
import { actorOf, allowed, apiError, AppEnv, auditStmt, authorize, body, C, envByKey, KEY_RE, projectByKey } from './util';
import { flagEnvActions, flagRes, flagSettingActions } from './policy';
import { applyEnvInstructions } from '../semantic';
import { applyJsonPatch, ENV_INSTRUCTIONS, FLAG_INSTRUCTIONS, Instruction, PatchOp } from '../semantic';
import { fromLdEnvConfig, ldFlag, page, wantsInternal } from './ldshape';

const KINDS: FlagKind[] = ['boolean', 'string', 'number', 'json'];

export const MIGRATION_STAGES: Record<number, string[]> = {
  2: ['off', 'complete'], 4: ['off', 'shadow', 'live', 'complete'], 6: ['off', 'dualwrite', 'shadow', 'live', 'rampdown', 'complete'],
};

function flagJson(f: any) {
  return {
    key: f.key,
    name: f.name,
    description: f.description,
    kind: f.kind,
    variations: JSON.parse(f.variations),
    tags: JSON.parse(f.tags),
    temporary: !!f.temporary,
    clientSideAvailability: JSON.parse(f.client_side),
    archived: !!f.archived,
    creationDate: f.created_at,
    updatedAt: f.updated_at,
    ...(f.migration_settings ? { purpose: 'migration', migrationSettings: JSON.parse(f.migration_settings) } : {}),
  };
}

async function loadFlag(c: C) {
  const p = await projectByKey(c.env, c.req.param('p')!);
  if (!p) return { error: apiError(c, 404, 'Project not found') };
  const f = await c.env.DB.prepare('SELECT * FROM flags WHERE project_id = ? AND key = ?').bind(p.id, c.req.param('f')).first<any>();
  if (!f) return { error: apiError(c, 404, 'Flag not found') };
  return { p, f };
}

async function refreshAllEnvs(c: C, projectId: string, flagKey: string) {
  const envs = await c.env.DB.prepare('SELECT id FROM environments WHERE project_id = ?').bind(projectId).all<any>();
  await Promise.all(envs.results.map((e) => hubFor(c.env, e.id).refreshFlag(e.id, flagKey)));
}

/** Highest variation index that an environment's targeting refers to. */
function maxVariationUsed(cfg: FlagEnvConfig): number {
  let m = cfg.offVariation ?? -1;
  const serve = (s: any) => {
    if (s?.rollout) for (const v of s.rollout.variations) m = Math.max(m, v.variation);
    else if (typeof s?.variation === 'number') m = Math.max(m, s.variation);
  };
  serve(cfg.fallthrough);
  cfg.rules.forEach(serve);
  cfg.targets.forEach((t) => (m = Math.max(m, t.variation)));
  return m;
}

/** Applies project-level settings. Returns the new row, or an error response. */
async function updateSettings(c: C, p: any, f: any, b: any, comment: string): Promise<any | Response> {
  const next: any = { ...f };
  if (typeof b.name === 'string') next.name = b.name || f.key;
  if (typeof b.description === 'string') next.description = b.description;
  if (Array.isArray(b.tags)) next.tags = JSON.stringify(b.tags.map(String));
  if (typeof b.temporary === 'boolean') next.temporary = b.temporary ? 1 : 0;
  if (b.clientSideAvailability) next.client_side = JSON.stringify({
    usingEnvironmentId: !!b.clientSideAvailability.usingEnvironmentId, usingMobileKey: !!b.clientSideAvailability.usingMobileKey,
  });
  else if (typeof b.includeInSnippet === 'boolean') next.client_side = JSON.stringify({ ...JSON.parse(f.client_side), usingEnvironmentId: b.includeInSnippet });
  if (b.customProperties && typeof b.customProperties === 'object') next.custom_properties = JSON.stringify(b.customProperties);
  if (b.maintainerId !== undefined) next.maintainer_id = b.maintainerId || null;
  if (typeof b.deprecated === 'boolean') next.deprecated = b.deprecated ? 1 : 0;
  if (b.defaults && Number.isInteger(b.defaults.onVariation) && Number.isInteger(b.defaults.offVariation)) {
    next.default_on = b.defaults.onVariation; next.default_off = b.defaults.offVariation;
  }
  if (Array.isArray(b.variations)) {
    b.variations = b.variations.map((v: any) => ({ value: v.value, ...(v.name ? { name: v.name } : {}), ...(v.description ? { description: v.description } : {}) }));
    try { validateVariations(f.kind, b.variations); } catch (e) {
      if (e instanceof ValidationError) return apiError(c, 400, e.message);
      throw e;
    }
    if (b.variations.length < JSON.parse(f.variations).length) {
      const used = await c.env.DB.prepare('SELECT config FROM flag_envs WHERE flag_id = ?').bind(f.id).all<any>();
      const max = Math.max(...used.results.map((u) => maxVariationUsed(JSON.parse(u.config))));
      if (max >= b.variations.length) return apiError(c, 400, `Variation ${max + 1} is still served by an environment's targeting`);
    }
    next.variations = JSON.stringify(b.variations);
  }
  if (f.migration_settings && b.migrationSettings && typeof b.migrationSettings === 'object') {
    const m = { ...JSON.parse(f.migration_settings) };
    if (typeof b.migrationSettings.checkRatio === 'number' && b.migrationSettings.checkRatio >= 0) m.checkRatio = Math.floor(b.migrationSettings.checkRatio);
    if (typeof b.migrationSettings.contextKind === 'string') m.contextKind = b.migrationSettings.contextKind;
    next.migration_settings = JSON.stringify(m);
  }
  const archiveChange = typeof b.archived === 'boolean' && (b.archived ? 1 : 0) !== f.archived;
  if (archiveChange) { next.archived = b.archived ? 1 : 0; next.archived_at = b.archived ? now() : null; }
  const fields = ['name', 'description', 'tags', 'temporary', 'client_side', 'variations', 'archived', 'custom_properties', 'maintainer_id', 'deprecated', 'default_on', 'default_off', 'migration_settings'];
  const changed = fields.some((k) => next[k] !== f[k]);
  if (!changed) return f;
  const acts = flagSettingActions(f, next);
  if (!authorize(c, 'writer', acts, flagRes(p, null, f))) return apiError(c, 403, `Your role does not allow ${acts.join(', ')} on ${f.key}`);
  next.updated_at = now();
  next.version = (f.version ?? 1) + 1;
  await c.env.DB.batch([
    c.env.DB.prepare(`UPDATE flags SET name = ?, description = ?, tags = ?, temporary = ?, client_side = ?, variations = ?, archived = ?, updated_at = ?,
        custom_properties = ?, maintainer_id = ?, deprecated = ?, default_on = ?, default_off = ?, archived_at = ?, version = ?, migration_settings = ? WHERE id = ?`)
      .bind(next.name, next.description, next.tags, next.temporary, next.client_side, next.variations, next.archived, next.updated_at,
        next.custom_properties ?? '{}', next.maintainer_id ?? null, next.deprecated ?? 0, next.default_on ?? null, next.default_off ?? null, next.archived_at ?? null, next.version,
        next.migration_settings ?? null, f.id),
    auditStmt(c.env, actorOf(c), p.id, null, 'flag', f.key, archiveChange ? (next.archived ? 'archive' : 'restore') : 'update-settings', comment, flagJson(f), flagJson(next)),
  ]);
  if (next.variations !== f.variations || next.client_side !== f.client_side || next.migration_settings !== f.migration_settings || archiveChange) await refreshAllEnvs(c, p.id, f.key);
  return next;
}

async function fullFlag(c: C, f: any) {
  const fes = await c.env.DB.prepare(`SELECT e.key AS env_key, fe.config, fe.version, fe.updated_at
    FROM flag_envs fe JOIN environments e ON e.id = fe.env_id WHERE fe.flag_id = ? ORDER BY e.sort_order`).bind(f.id).all<any>();
  const environments: Record<string, any> = {};
  for (const x of fes.results) environments[x.env_key] = { ...JSON.parse(x.config), _version: x.version, lastModified: x.updated_at };
  return { ...flagJson(f), environments };
}

async function envRows(c: C, flagId: string, envFilter?: string[]) {
  const fes = await c.env.DB.prepare(`SELECT e.key, e.name, fe.config, fe.version, fe.updated_at
    FROM flag_envs fe JOIN environments e ON e.id = fe.env_id WHERE fe.flag_id = ? ORDER BY e.sort_order`).bind(flagId).all<any>();
  return fes.results.filter((x) => !envFilter?.length || envFilter.includes(x.key))
    .map((x) => ({ key: x.key, name: x.name, config: JSON.parse(x.config), version: x.version, updatedAt: x.updated_at }));
}

/** Does this environment ask for approval before this flag's targeting changes? */
export function approvalRequired(e: any, f: any): boolean {
  const s = e.approval_settings ? JSON.parse(e.approval_settings) : null;
  if (!s?.required) return false;
  const tags: string[] = s.requiredApprovalTags ?? [];
  return !tags.length || tags.some((t) => JSON.parse(f.tags ?? '[]').includes(t));
}

const approvalError = (c: C) => c.json({ code: 'approval_required', message: 'This environment requires an approved change request for flag changes. Request approval instead.' }, 403);

/**
 * Checks that the caller may make exactly these targeting changes (LaunchDarkly's flag
 * actions, so custom roles can allow, say, only toggling in production) and that the
 * environment doesn't require approval, then writes through the environment's hub.
 */
export async function writeEnv(c: C, p: any, e: any, f: any, cfg: FlagEnvConfig, expected: number | null, comment: string, action = 'update',
  opts: { viaApproval?: boolean; actor?: any } = {}): Promise<Response | { version: number; config: FlagEnvConfig }> {
  const cur = await c.env.DB.prepare('SELECT config FROM flag_envs WHERE flag_id = ? AND env_id = ?').bind(f.id, e.id).first<any>();
  const actions = flagEnvActions(cur ? JSON.parse(cur.config) : {}, cfg);
  if (!opts.viaApproval && !authorize(c, 'writer', actions.length ? actions : ['updateRules'], flagRes(p, e, f))) {
    return apiError(c, 403, `Your role does not allow ${actions.join(', ') || 'changes'} on ${f.key} in ${e.key}`);
  }
  if (!opts.viaApproval && actions.length && approvalRequired(e, f)) return approvalError(c);
  if (!opts.viaApproval && actions.length && e.require_comments && !comment?.trim()) return apiError(c, 400, 'This environment requires a comment with every change');
  const res = await hubFor(c.env, e.id).updateFlagEnv(e.id, f.key, cfg, expected, opts.actor ?? actorOf(c), comment, action);
  if (!res.ok) return apiError(c, (res as any).status, (res as any).error);
  return (res as any).value;
}

/** The flag as the caller wants it: LaunchDarkly's shape, or LaunchLightly's for the dashboard. */
async function flagOut(c: C, p: any, f: any) {
  if (wantsInternal(c)) return fullFlag(c, f);
  const envs = c.req.query('env') ? c.req.queries('env')!.flatMap((e) => e.split(',')) : undefined;
  return ldFlag(f, p.key, await envRows(c, f.id, envs));
}

async function semanticPatch(c: C, p: any, f: any, b: any) {
  const instructions: Instruction[] = Array.isArray(b.instructions) ? b.instructions : [];
  if (!instructions.length) return apiError(c, 400, 'Send { instructions: [...] }');
  const flagLevel = instructions.filter((i) => (FLAG_INSTRUCTIONS as readonly string[]).includes(i.kind));
  const envLevel = instructions.filter((i) => !(FLAG_INSTRUCTIONS as readonly string[]).includes(i.kind));
  const unknown = envLevel.find((i) => !(ENV_INSTRUCTIONS as readonly string[]).includes(i.kind));
  if (unknown) return apiError(c, 400, `Unsupported instruction: ${unknown.kind}`);
  let row = f;
  if (flagLevel.length) {
    const s: any = {};
    const tags: string[] = JSON.parse(f.tags);
    for (const i of flagLevel) {
      if (i.kind === 'updateName') s.name = String(i.value ?? '');
      if (i.kind === 'updateDescription') s.description = String(i.value ?? '');
      if (i.kind === 'addTags') s.tags = Array.from(new Set([...(s.tags ?? tags), ...(i.values ?? [])]));
      if (i.kind === 'removeTags') s.tags = (s.tags ?? tags).filter((t: string) => !(i.values ?? []).includes(t));
      if (i.kind === 'markTemporary') s.temporary = true;
      if (i.kind === 'markPermanent') s.temporary = false;
      if (i.kind === 'archiveFlag') s.archived = true;
      if (i.kind === 'restoreFlag') s.archived = false;
    }
    const res = await updateSettings(c, p, f, s, b.comment ?? '');
    if (res instanceof Response) return res;
    row = res;
  }
  if (envLevel.length) {
    if (!b.environmentKey) return apiError(c, 400, 'environmentKey is required for targeting instructions');
    const e = await envByKey(c.env, p.id, b.environmentKey);
    if (!e) return apiError(c, 404, 'Environment not found');
    const fe = await c.env.DB.prepare('SELECT config FROM flag_envs WHERE flag_id = ? AND env_id = ?').bind(f.id, e.id).first<any>();
    let after: FlagEnvConfig;
    try { after = applyEnvInstructions(JSON.parse(fe.config), envLevel, f.id); } catch (x) {
      if (x instanceof ValidationError) return apiError(c, 400, x.message);
      throw x;
    }
    const acts = flagEnvActions(JSON.parse(fe.config), after);
    if (!authorize(c, 'writer', acts.length ? acts : ['updateRules'], flagRes(p, e, f))) return apiError(c, 403, `Your role does not allow ${acts.join(', ')} on ${f.key} in ${e.key}`);
    if (acts.length && approvalRequired(e, f)) return approvalError(c);
    const res = await hubFor(c.env, e.id).applyInstructions(e.id, f.key, envLevel, null, actorOf(c), b.comment ?? '');
    if (!res.ok) return apiError(c, (res as any).status, (res as any).error);
  }
  return c.json(await flagOut(c, p, row));
}

/**
 * JSON Patch against the flag document: LaunchDarkly's shape by default (what Terraform
 * and other tools patch), LaunchLightly's own with `X-LaunchLightly-Shape: internal`.
 */
async function jsonPatch(c: C, p: any, f: any, ops: PatchOp[], comment: string) {
  const internal = wantsInternal(c);
  const envs = await envRows(c, f.id);
  const strip = (cfg: any) => { const { _version, lastModified, ...rest } = cfg; return rest; };
  const doc: any = internal
    ? { ...(await fullFlag(c, f)), environments: Object.fromEntries(envs.map((e) => [e.key, e.config])) }
    : ldFlag(f, p.key, envs);
  let next: any;
  try { next = applyJsonPatch(doc, ops); } catch (e) {
    if (e instanceof ValidationError) return apiError(c, 400, e.message);
    throw e;
  }
  for (const k of ['key', 'creationDate']) if (JSON.stringify(next[k]) !== JSON.stringify(doc[k])) return apiError(c, 400, `${k} cannot be changed`);
  if (internal && JSON.stringify(next.kind) !== JSON.stringify(doc.kind)) return apiError(c, 400, 'kind cannot be changed');
  if (Object.keys(next.environments ?? {}).sort().join() !== Object.keys(doc.environments ?? {}).sort().join()) return apiError(c, 400, 'Environments cannot be added or removed here');
  const settings = { ...next };
  if (!internal && JSON.stringify(next.includeInSnippet) !== JSON.stringify(doc.includeInSnippet)
    && JSON.stringify(next.clientSideAvailability) === JSON.stringify(doc.clientSideAvailability)) delete settings.clientSideAvailability;
  const res = await updateSettings(c, p, f, settings, comment);
  if (res instanceof Response) return res;
  // Settings changes (variations, availability) re-version every environment.
  const versions = new Map((await envRows(c, f.id)).map((e) => [e.key, e.version]));
  for (const e of envs) {
    const before = internal ? doc.environments[e.key] : fromLdEnvConfig(doc.environments[e.key]);
    const after = internal ? strip(next.environments[e.key]) : fromLdEnvConfig(next.environments[e.key]);
    if (JSON.stringify(after) === JSON.stringify(internal ? strip(before) : before)) continue;
    const row = await envByKey(c.env, p.id, e.key);
    const r = await writeEnv(c, p, row, f, after, versions.get(e.key) ?? e.version, comment, 'json-patch');
    if (r instanceof Response) return r;
  }
  return c.json(await flagOut(c, p, res));
}

/** LaunchDarkly creates flags without a kind; work it out from the variations. */
function inferKind(b: any): FlagKind {
  if (b.kind && KINDS.includes(b.kind)) return b.kind;
  const vs: unknown[] = (b.variations ?? []).map((v: any) => v.value);
  if (!vs.length || (vs.length === 2 && vs[0] === true && vs[1] === false)) return 'boolean';
  if (vs.every((v) => typeof v === 'string')) return 'string';
  if (vs.every((v) => typeof v === 'number')) return 'number';
  return 'json';
}

export function registerFlagRoutes(app: Hono<AppEnv>) {
  app.get('/api/v2/flags/:p', async (c) => {
    const p = await projectByKey(c.env, c.req.param('p')!);
    if (!p) return apiError(c as C, 404, 'Project not found');
    const [flags, fes] = await c.env.DB.batch([
      c.env.DB.prepare('SELECT * FROM flags WHERE project_id = ? ORDER BY created_at DESC').bind(p.id),
      c.env.DB.prepare(`SELECT fe.flag_id, e.key AS env_key, e.name AS env_name, fe.config, fe.version, fe.updated_at
        FROM flag_envs fe JOIN environments e ON e.id = fe.env_id WHERE e.project_id = ? ORDER BY e.sort_order`).bind(p.id),
    ]);
    const byFlag = new Map<string, Record<string, unknown>>();
    for (const r of fes.results as any[]) {
      const cfg = JSON.parse(r.config) as FlagEnvConfig;
      const m = byFlag.get(r.flag_id) ?? {};
      m[r.env_key] = { on: cfg.on, version: r.version, lastModified: r.updated_at, rules: cfg.rules.length, targets: cfg.targets.reduce((n, t) => n + t.values.length, 0) };
      byFlag.set(r.flag_id, m);
    }
    if (wantsInternal(c as C)) return c.json({ items: (flags.results as any[]).map((f) => ({ ...flagJson(f), environments: byFlag.get(f.id) ?? {} })) });
    // LaunchDarkly's list: archived flags only with filter=archived:true; filter by query, tags, state.
    const filters = Object.fromEntries((c.req.query('filter') ?? '').split(',').filter(Boolean).map((x) => { const i = x.indexOf(':'); return [x.slice(0, i), x.slice(i + 1)]; }));
    const envFilter = c.req.query('env') ? c.req.queries('env')!.flatMap((e) => e.split(',')) : undefined;
    const allEnvs = new Map<string, any[]>();
    for (const r of fes.results as any[]) {
      const list = allEnvs.get(r.flag_id) ?? [];
      if (!envFilter || envFilter.includes(r.env_key)) list.push({ key: r.env_key, name: r.env_name, config: JSON.parse(r.config), version: r.version, updatedAt: r.updated_at });
      allEnvs.set(r.flag_id, list);
    }
    let rows = (flags.results as any[]);
    rows = filters.archived === 'true' || filters.state === 'archived' ? rows.filter((f) => f.archived) : rows.filter((f) => !f.archived);
    if (filters.query) rows = rows.filter((f) => f.key.includes(filters.query) || f.name.toLowerCase().includes(filters.query.toLowerCase()));
    if (filters.tags) rows = rows.filter((f) => filters.tags.split('+').every((t: string) => JSON.parse(f.tags).includes(t)));
    if (c.req.query('tag')) rows = rows.filter((f) => JSON.parse(f.tags).includes(c.req.query('tag')));
    if (c.req.query('sort') === 'name') rows = [...rows].sort((a, b) => a.name.localeCompare(b.name));
    const items = rows.map((f) => ldFlag(f, p.key, c.req.query('summary') === 'false' || c.req.query('summary') === '0' || envFilter ? allEnvs.get(f.id) ?? [] : allEnvs.get(f.id) ?? []));
    return c.json(page(c, items, `/api/v2/flags/${p.key}`));
  });

  app.post('/api/v2/flags/:p', async (c) => {
    const p = await projectByKey(c.env, c.req.param('p')!);
    if (!p) return apiError(c as C, 404, 'Project not found');
    const b = await body<{
      key: string; name?: string; description?: string; kind?: FlagKind; variations?: Variation[]; tags?: string[];
      temporary?: boolean; clientSideAvailability?: { usingEnvironmentId: boolean; usingMobileKey: boolean };
      defaults?: { onVariation: number; offVariation: number };
    }>(c as C);
    if (!b || !KEY_RE.test(b.key ?? '')) return apiError(c as C, 400, 'Flag key may use letters, numbers, dots, dashes and underscores');
    if (!authorize(c as C, 'writer', ['createFlag'], flagRes(p, null, { key: b.key, tags: JSON.stringify(b.tags ?? []) }))) return apiError(c as C, 403, 'Your role does not allow creating flags here');
    const lb = b as any;
    // Migration flags (LaunchDarkly's purpose "migration"): string variations, one per stage.
    let migration: { contextKind: string; stageCount: number; checkRatio?: number } | null = null;
    if (lb.purpose === 'migration') {
      const stageCount = Number(lb.migrationSettings?.stageCount ?? 6);
      const stages = MIGRATION_STAGES[stageCount];
      if (!stages) return apiError(c as C, 400, 'migrationSettings.stageCount must be 2, 4 or 6');
      migration = { contextKind: String(lb.migrationSettings?.contextKind ?? 'user'), stageCount };
      if (typeof lb.migrationSettings?.checkRatio === 'number') migration.checkRatio = lb.migrationSettings.checkRatio;
      b.kind = 'string';
      b.variations = stages.map((v) => ({ value: v, name: v[0].toUpperCase() + v.slice(1) })) as any;
      b.defaults = { onVariation: 0, offVariation: 0 };
    }
    const kind = inferKind(b);
    if (b.variations) b.variations = b.variations.map((v: any) => ({ value: v.value, ...(v.name ? { name: v.name } : {}), ...(v.description ? { description: v.description } : {}) }));
    if (!KINDS.includes(kind)) return apiError(c as C, 400, 'Kind must be boolean, string, number or json');
    const variations = kind === 'boolean' && !b.variations ? [{ value: true }, { value: false }] : (b.variations ?? []);
    try { validateVariations(kind, variations); } catch (e) {
      if (e instanceof ValidationError) return apiError(c as C, 400, e.message);
      throw e;
    }
    const n = variations.length;
    const d = b.defaults;
    if (d && ([d.onVariation, d.offVariation].some((i) => !Number.isInteger(i) || i < 0 || i >= n))) return apiError(c as C, 400, 'Default variations are out of range');
    if (await c.env.DB.prepare('SELECT 1 FROM flags WHERE project_id = ? AND key = ?').bind(p.id, b.key).first()) {
      return apiError(c as C, 409, 'A flag with this key already exists');
    }
    const id = newId();
    const t = now();
    const projectDefault = JSON.parse(p.default_client_side ?? '{"usingEnvironmentId":false,"usingMobileKey":true}');
    const clientSide = b.clientSideAvailability
      ?? (typeof lb.includeInSnippet === 'boolean' ? { ...projectDefault, usingEnvironmentId: lb.includeInSnippet } : projectDefault);
    const cfg = defaultEnvConfig(kind, n, d?.onVariation, d?.offVariation);
    const envs = await c.env.DB.prepare('SELECT id FROM environments WHERE project_id = ?').bind(p.id).all<any>();
    const row = {
      id, project_id: p.id, key: b.key, name: b.name || b.key, description: b.description ?? '', kind,
      variations: JSON.stringify(variations), tags: JSON.stringify(b.tags ?? []), temporary: b.temporary === false ? 0 : 1,
      client_side: JSON.stringify(clientSide), salt: crypto.randomUUID().replace(/-/g, ''), archived: 0, created_at: t, updated_at: t,
      custom_properties: JSON.stringify(lb.customProperties ?? {}), maintainer_id: lb.maintainerId ?? c.get('user').id, deprecated: 0,
      default_on: d?.onVariation ?? null, default_off: d?.offVariation ?? null, version: 1,
      migration_settings: migration ? JSON.stringify(migration) : null,
    };
    await c.env.DB.batch([
      c.env.DB.prepare(`INSERT INTO flags (${Object.keys(row).join(', ')}) VALUES (${Object.keys(row).map(() => '?').join(', ')})`).bind(...Object.values(row)),
      ...envs.results.map((e) => c.env.DB.prepare('INSERT INTO flag_envs (flag_id, env_id, config, version, updated_at) VALUES (?, ?, ?, 0, ?)')
        .bind(id, e.id, JSON.stringify(cfg), t)),
      auditStmt(c.env, actorOf(c as C), p.id, null, 'flag', b.key, 'create', '', undefined, flagJson(row)),
    ]);
    await refreshAllEnvs(c as C, p.id, b.key);
    return c.json(wantsInternal(c as C) ? flagJson(row) : await flagOut(c as C, p, row), 201);
  });

  app.get('/api/v2/flags/:p/:f', async (c) => {
    const r = await loadFlag(c as C);
    if (r.error) return r.error;
    return c.json(await flagOut(c as C, r.p, r.f));
  });

  // PATCH a flag. Three body styles, as in LaunchDarkly's REST API:
  // - semantic patch: Content-Type "application/json; domain-model=launchdarkly.semanticpatch",
  //   { environmentKey?, instructions: [...], comment? }
  // - JSON Patch: [ops] or { patch: [ops], comment? } against the document GET returns
  // - plain settings: { name?, description?, tags?, temporary?, variations?, clientSideAvailability? }
  app.patch('/api/v2/flags/:p/:f', async (c) => {
    const r = await loadFlag(c as C);
    if (r.error) return r.error;
    const raw = await body<any>(c as C);
    if (!raw) return apiError(c as C, 400, 'Send JSON');
    const ct = c.req.header('Content-Type') ?? '';
    if (ct.includes('semanticpatch')) return semanticPatch(c as C, r.p, r.f, raw);
    if (Array.isArray(raw) || Array.isArray(raw.patch)) return jsonPatch(c as C, r.p, r.f, Array.isArray(raw) ? raw : raw.patch, raw.comment ?? '');
    const res = await updateSettings(c as C, r.p, r.f, raw, raw.comment ?? '');
    return res instanceof Response ? res : c.json(wantsInternal(c as C) ? flagJson(res) : await flagOut(c as C, r.p, res));
  });

  // Replace one environment's targeting. `version` must match what the editor loaded.
  app.put('/api/v2/flags/:p/:f/environments/:e', async (c) => {
    const r = await loadFlag(c as C);
    if (r.error) return r.error;
    const e = await envByKey(c.env, r.p.id, c.req.param('e')!);
    if (!e) return apiError(c as C, 404, 'Environment not found');
    const b = await body<{ config: FlagEnvConfig; version?: number; comment?: string }>(c as C);
    if (!b?.config) return apiError(c as C, 400, 'Send { config, version }');
    const cfg: FlagEnvConfig = fromLdEnvConfig(b.config);
    const res = await writeEnv(c as C, r.p, e, r.f, cfg, b.version ?? null, b.comment ?? '');
    if (res instanceof Response) return res;
    return c.json({ ...res.config, _version: res.version });
  });

  app.post('/api/v2/flags/:p/:f/environments/:e/toggle', async (c) => {
    const r = await loadFlag(c as C);
    if (r.error) return r.error;
    const e = await envByKey(c.env, r.p.id, c.req.param('e')!);
    if (!e) return apiError(c as C, 404, 'Environment not found');
    const b = await body<{ on: boolean; comment?: string }>(c as C);
    if (typeof b?.on !== 'boolean') return apiError(c as C, 400, 'Send { on: true | false }');
    const fe = await c.env.DB.prepare('SELECT config FROM flag_envs WHERE flag_id = ? AND env_id = ?').bind(r.f.id, e.id).first<any>();
    const cfg = { ...JSON.parse(fe.config), on: b.on };
    const res = await writeEnv(c as C, r.p, e, r.f, cfg, null, b.comment ?? '', b.on ? 'turn-on' : 'turn-off');
    if (res instanceof Response) return res;
    return c.json({ on: b.on, _version: res.version });
  });

  // Copy one environment's targeting to another (variations are shared, so indexes stay valid).
  app.post('/api/v2/flags/:p/:f/copy', async (c) => {
    const r = await loadFlag(c as C);
    if (r.error) return r.error;
    const b = await body<{ source: string; target: string; includeOn?: boolean; comment?: string }>(c as C);
    const src = b && await envByKey(c.env, r.p.id, b.source);
    const dst = b && await envByKey(c.env, r.p.id, b.target);
    if (!src || !dst) return apiError(c as C, 404, 'Environment not found');
    const [sfe, dfe] = await Promise.all([src, dst].map((e) => c.env.DB.prepare('SELECT config FROM flag_envs WHERE flag_id = ? AND env_id = ?').bind(r.f.id, e.id).first<any>()));
    const cfg = JSON.parse(sfe.config);
    if (!b!.includeOn) cfg.on = JSON.parse(dfe.config).on;
    const res = await writeEnv(c as C, r.p, dst, r.f, cfg, null, b!.comment || `Copied from ${src.name}`, 'copy');
    if (res instanceof Response) return res;
    return c.json({ ...cfg, _version: res.version });
  });

  app.post('/api/v2/flags/:p/:f/archive', async (c) => {
    const r = await loadFlag(c as C);
    if (r.error) return r.error;
    if (!authorize(c as C, 'writer', ['archiveFlag'], flagRes(r.p, null, r.f))) return apiError(c as C, 403, 'Your role does not allow archiving this flag');
    const b = await body<{ archived: boolean; comment?: string }>(c as C);
    const archived = b?.archived !== false;
    if (archived) {
      // Refuse while another flag lists this one as a prerequisite.
      const deps = await c.env.DB.prepare(`SELECT DISTINCT f.key FROM flag_envs fe JOIN flags f ON f.id = fe.flag_id
        WHERE f.project_id = ? AND f.archived = 0 AND f.id != ? AND fe.config LIKE ?`).bind(r.p.id, r.f.id, `%"key":"${r.f.key}"%`).all<any>();
      if (deps.results.length) return apiError(c as C, 400, `Flags still depend on this one: ${deps.results.map((d) => d.key).join(', ')}`);
    }
    await c.env.DB.batch([
      c.env.DB.prepare('UPDATE flags SET archived = ?, updated_at = ? WHERE id = ?').bind(archived ? 1 : 0, now(), r.f.id),
      auditStmt(c.env, actorOf(c as C), r.p.id, null, 'flag', r.f.key, archived ? 'archive' : 'restore', b?.comment ?? '', undefined, undefined),
    ]);
    await refreshAllEnvs(c as C, r.p.id, r.f.key);
    return c.json({ ...flagJson(r.f), archived });
  });

  app.delete('/api/v2/flags/:p/:f', async (c) => {
    // The dashboard asks for archiving first; the API (Terraform, scripts) deletes directly, as LaunchDarkly's does.
    const internal = wantsInternal(c as C);
    const r = await loadFlag(c as C);
    if (r.error) return r.error;
    if (!authorize(c as C, internal ? 'admin' : 'writer', ['deleteFlag'], flagRes(r.p, null, r.f))) return apiError(c as C, 403, internal ? 'Only admins can delete flags' : 'Your role does not allow deleting this flag');
    if (internal && !r.f.archived) return apiError(c as C, 400, 'Archive the flag before deleting it');
    if (!r.f.archived) {
      const deps = await c.env.DB.prepare(`SELECT DISTINCT f.key FROM flag_envs fe JOIN flags f ON f.id = fe.flag_id
        WHERE f.project_id = ? AND f.id != ? AND fe.config LIKE ?`).bind(r.p.id, r.f.id, `%"key":"${r.f.key}"%`).all<any>();
      if (deps.results.length) return apiError(c as C, 400, `Flags still depend on this one: ${deps.results.map((d) => d.key).join(', ')}`);
    }
    await c.env.DB.batch([
      c.env.DB.prepare('DELETE FROM flags WHERE id = ?').bind(r.f.id),
      auditStmt(c.env, actorOf(c as C), r.p.id, null, 'flag', r.f.key, 'delete', '', flagJson(r.f), null),
    ]);
    await refreshAllEnvs(c as C, r.p.id, r.f.key);
    return c.body(null, 204);
  });

  // ---- scheduled changes (applied by the environment hub's alarm) ----
  app.get('/api/v2/flags/:p/:f/environments/:e/scheduled', async (c) => {
    const r = await loadFlag(c as C);
    if (r.error) return r.error;
    const e = await envByKey(c.env, r.p.id, c.req.param('e')!);
    if (!e) return apiError(c as C, 404, 'Environment not found');
    const rows = await c.env.DB.prepare('SELECT * FROM scheduled_changes WHERE env_id = ? AND flag_key = ? ORDER BY execute_at DESC LIMIT 50').bind(e.id, r.f.key).all<any>();
    return c.json({ items: rows.results.map((x) => ({ _id: x.id, executionDate: x.execute_at, instructions: JSON.parse(x.instructions), comment: x.comment, createdBy: x.created_by, status: x.status, result: x.result })) });
  });

  app.post('/api/v2/flags/:p/:f/environments/:e/scheduled', async (c) => {
    if (!allowed(c as C, 'writer')) return apiError(c as C, 403, 'Readers cannot schedule changes');
    const r = await loadFlag(c as C);
    if (r.error) return r.error;
    const e = await envByKey(c.env, r.p.id, c.req.param('e')!);
    if (!e) return apiError(c as C, 404, 'Environment not found');
    const b = await body<{ executionDate: number; instructions: Instruction[]; comment?: string }>(c as C);
    if (!b || !Number.isFinite(b.executionDate) || b.executionDate < Date.now() - 60_000) return apiError(c as C, 400, 'executionDate must be a future time in milliseconds');
    if (!Array.isArray(b.instructions) || !b.instructions.length || b.instructions.some((i) => !(ENV_INSTRUCTIONS as readonly string[]).includes(i.kind))) {
      return apiError(c as C, 400, `instructions must use: ${ENV_INSTRUCTIONS.join(', ')}`);
    }
    const id = newId();
    await c.env.DB.batch([
      c.env.DB.prepare('INSERT INTO scheduled_changes (id, env_id, flag_key, execute_at, instructions, comment, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .bind(id, e.id, r.f.key, b.executionDate, JSON.stringify(b.instructions), b.comment ?? '', actorOf(c as C).name, now()),
      auditStmt(c.env, actorOf(c as C), r.p.id, e.id, 'flag', r.f.key, 'schedule', b.comment ?? '', undefined, { executionDate: b.executionDate, instructions: b.instructions }),
    ]);
    await hubFor(c.env, e.id).scheduleChanged(e.id);
    return c.json({ _id: id, executionDate: b.executionDate, instructions: b.instructions, status: 'pending' }, 201);
  });

  app.delete('/api/v2/flags/:p/:f/environments/:e/scheduled/:id', async (c) => {
    if (!allowed(c as C, 'writer')) return apiError(c as C, 403, 'Readers cannot cancel scheduled changes');
    const r = await loadFlag(c as C);
    if (r.error) return r.error;
    const e = await envByKey(c.env, r.p.id, c.req.param('e')!);
    if (!e) return apiError(c as C, 404, 'Environment not found');
    const res = await c.env.DB.prepare("DELETE FROM scheduled_changes WHERE id = ? AND env_id = ? AND status = 'pending'").bind(c.req.param('id'), e.id).run();
    if (!res.meta.changes) return apiError(c as C, 404, 'No pending change with that id');
    await auditStmt(c.env, actorOf(c as C), r.p.id, e.id, 'flag', r.f.key, 'cancel-schedule', '', undefined, undefined).run();
    await hubFor(c.env, e.id).scheduleChanged(e.id);
    return c.body(null, 204);
  });
}
