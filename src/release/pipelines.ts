// Release pipelines: an ordered list of phases, each a set of environments (audiences) with a
// release strategy. A flag added to a pipeline moves through it phase by phase: starting a
// phase releases the flag's release variation to each audience, at once or as a
// progressive or guarded rollout; completing it lets the next phase start.
import type { Hono } from 'hono';
import type { Env, Actor } from '../env';
import { newId, now } from '../crypto';
import { hubFor } from '../sdk/stream';
import { variationId } from '../api/ldshape';
import { flagRes } from '../api/policy';
import { actorOf, apiError, AppEnv, auditStmt, authorize, allowed, body, C, KEY_RE, projectByKey } from '../api/util';
import { rolloutJson, startRollout, Stage } from './rollouts';

const link = (href: string) => ({ href, type: 'application/json' });
const STRATEGIES = ['immediate-rollout', 'progressive-rollout', 'guarded-rollout'];

interface AudienceIn { environmentKey: string; name?: string; segmentKeys?: string[]; configuration?: any }
interface PhaseIn { name: string; audiences: AudienceIn[]; configuration?: any }

async function validatePhases(env: Env, projectId: string, phases: unknown): Promise<string | null> {
  if (!Array.isArray(phases) || !phases.length) return 'A pipeline needs at least one phase';
  for (const ph of phases as PhaseIn[]) {
    if (!ph?.name) return 'Each phase needs a name';
    if (!Array.isArray(ph.audiences) || !ph.audiences.length) return `Phase ${ph.name} needs at least one audience`;
    for (const a of ph.audiences) {
      if (!(await env.DB.prepare('SELECT 1 FROM environments WHERE project_id = ? AND key = ?').bind(projectId, a.environmentKey).first())) return `Environment ${a.environmentKey} not found`;
      const st = a.configuration?.releaseStrategy ?? 'immediate-rollout';
      if (!STRATEGIES.includes(st)) return `releaseStrategy must be one of ${STRATEGIES.join(', ')}`;
    }
  }
  return null;
}

/** Gives phases and audiences stable ids, keeping the ids of phases that already had one. */
function withIds(phases: PhaseIn[], old: any[] = []) {
  return phases.map((ph: any, i) => ({
    id: ph.id ?? old[i]?.id ?? newId(), name: ph.name, configuration: ph.configuration ?? undefined,
    audiences: ph.audiences.map((a: any, j: number) => ({
      id: a.id ?? old[i]?.audiences?.[j]?.id ?? newId(), environmentKey: a.environmentKey ?? a.environment?.key, name: a.name ?? a.environmentKey,
      segmentKeys: a.segmentKeys ?? undefined, configuration: { releaseStrategy: 'immediate-rollout', requireApproval: false, ...(a.configuration ?? {}) },
    })),
  }));
}

async function envNames(env: Env, projectId: string) {
  const rows = await env.DB.prepare('SELECT key, name, color FROM environments WHERE project_id = ?').bind(projectId).all<any>();
  return new Map(rows.results.map((e: any) => [e.key, e]));
}

async function pipelineJson(env: Env, pl: any, projectKey: string) {
  const names = await envNames(env, pl.project_id);
  return {
    key: pl.key, name: pl.name, description: pl.description, tags: JSON.parse(pl.tags), createdAt: new Date(pl.created_at).toISOString(), _version: pl.version,
    isProjectDefault: !!pl.is_default,
    phases: JSON.parse(pl.phases).map((ph: any) => ({ ...ph, audiences: ph.audiences.map((a: any) => ({
      _id: a.id, name: a.name, segmentKeys: a.segmentKeys, configuration: a.configuration,
      environment: { key: a.environmentKey, name: names.get(a.environmentKey)?.name ?? a.environmentKey, color: names.get(a.environmentKey)?.color ?? '' },
    })) })),
    _links: { self: link(`/api/v2/projects/${projectKey}/release-pipelines/${pl.key}`) },
  };
}

async function releaseJson(env: Env, rel: any, projectKey: string, flagId: string) {
  const pl = await env.DB.prepare('SELECT * FROM release_pipelines WHERE project_id = ? AND key = ?').bind(rel.project_id, rel.pipeline_key).first<any>();
  const names = await envNames(env, rel.project_id);
  const phases = JSON.parse(rel.phases);
  const out = [];
  for (const ph of phases) {
    const audiences = [];
    for (const a of ph.audiences) {
      let status = ph.status === 'not_started' ? 'not_started' : 'released';
      let rollout: any;
      if (a.rolloutId) {
        const r = await env.DB.prepare('SELECT * FROM rollouts WHERE id = ?').bind(a.rolloutId).first<any>();
        if (r) { status = r.status === 'running' ? 'rolling_out' : r.status === 'completed' ? 'released' : r.status; rollout = rolloutJson(r, projectKey, a.environmentKey); }
      }
      audiences.push({ _id: a.id, name: a.name, environment: { key: a.environmentKey, name: names.get(a.environmentKey)?.name ?? a.environmentKey },
        configuration: a.configuration, segmentKeys: a.segmentKeys, status, ...(rollout ? { _rollout: rollout } : {}) });
    }
    out.push({ _id: ph.id, _name: ph.name, status: ph.status, complete: ph.status === 'complete', started: ph.status !== 'not_started',
      _creationDate: rel.created_at, _startedDate: ph.startedAt, _completionDate: ph.completedAt, _completedBy: ph.completedBy, _audiences: audiences });
  }
  return {
    name: pl?.name ?? rel.pipeline_key, releasePipelineKey: rel.pipeline_key, releasePipelineDescription: pl?.description ?? '',
    _releaseVariationId: variationId(flagId, rel.release_variation), releaseVariation: rel.release_variation, _version: rel.version, phases: out,
    _links: { self: link(`/api/v2/flags/${projectKey}/${rel.flag_key}/release`) },
  };
}

/** Releases the flag to one audience: at once (flag on, fallthrough or the audience's segments serve the release variation) or by rollout. */
async function releaseToAudience(env: Env, p: any, f: any, rel: any, a: any, actor: Actor): Promise<{ ok: boolean; error?: string; rolloutId?: string }> {
  const e = await env.DB.prepare('SELECT * FROM environments WHERE project_id = ? AND key = ?').bind(p.id, a.environmentKey).first<any>();
  if (!e) return { ok: false, error: `Environment ${a.environmentKey} no longer exists` };
  const fe = await env.DB.prepare('SELECT config, version FROM flag_envs WHERE flag_id = ? AND env_id = ?').bind(f.id, e.id).first<any>();
  const cfg = JSON.parse(fe.config);
  const strategy = a.configuration?.releaseStrategy ?? 'immediate-rollout';
  if (a.segmentKeys?.length) {
    // Release to the segments only: a rule that serves the release variation to them.
    const ruleId = `release-${a.id}`;
    const rule = { id: ruleId, clauses: [{ contextKind: 'user', attribute: 'segmentMatch', op: 'segmentMatch', values: a.segmentKeys, negate: false }], variation: rel.release_variation, description: `Release pipeline ${rel.pipeline_key}` };
    const next = { ...cfg, on: true, rules: [...(cfg.rules ?? []).filter((r: any) => r.id !== ruleId), rule] };
    const res = await hubFor(env, e.id).updateFlagEnv(e.id, f.key, next, fe.version, actor, `Release pipeline ${rel.pipeline_key}: released to ${a.name}`, 'release');
    return res.ok ? { ok: true } : { ok: false, error: (res as any).error };
  }
  if (strategy === 'immediate-rollout') {
    const res = await hubFor(env, e.id).updateFlagEnv(e.id, f.key, { ...cfg, on: true, fallthrough: { variation: rel.release_variation } }, fe.version, actor,
      `Release pipeline ${rel.pipeline_key}: released to ${a.name}`, 'release');
    return res.ok ? { ok: true } : { ok: false, error: (res as any).error };
  }
  const g = a.configuration?.releaseGuardianConfiguration ?? {};
  const stages: Stage[] | undefined = a.configuration?.stages ?? (g.rolloutWeight
    ? [{ allocation: Number(g.rolloutWeight), durationMillis: Number(g.monitoringWindowMilliseconds ?? 3600_000) }] : undefined);
  const res = await startRollout(env, p, e, f.key, {
    kind: strategy === 'guarded-rollout' ? 'guarded' : 'progressive', variation: rel.release_variation, stages,
    contextKind: g.randomizationUnit ?? 'user', rollbackOnRegression: g.rollbackOnRegression !== false, metrics: (a.configuration?.metricKeys ?? []).map((k: string) => ({ key: k })),
    minSampleSize: a.configuration?.minSampleSize, checkIntervalMillis: a.configuration?.checkIntervalMillis, releaseId: rel.id,
  }, actor);
  return res.ok ? { ok: true, rolloutId: res.row.id } : { ok: false, error: res.error };
}

export function registerPipelineRoutes(app: Hono<AppEnv>) {
  const pbase = '/api/v2/projects/:p/release-pipelines';
  app.get(pbase, async (c) => {
    const p = await projectByKey(c.env, c.req.param('p') ?? '');
    if (!p) return apiError(c as C, 404, 'Project not found');
    const rows = await c.env.DB.prepare('SELECT * FROM release_pipelines WHERE project_id = ? ORDER BY created_at').bind(p.id).all<any>();
    const items = await Promise.all(rows.results.map((r) => pipelineJson(c.env, r, p.key)));
    return c.json({ items, totalCount: items.length });
  });
  app.get(`${pbase}/:key`, async (c) => {
    const p = await projectByKey(c.env, c.req.param('p') ?? '');
    const pl = p && await c.env.DB.prepare('SELECT * FROM release_pipelines WHERE project_id = ? AND key = ?').bind(p.id, c.req.param('key')).first<any>();
    return pl ? c.json(await pipelineJson(c.env, pl, p!.key)) : apiError(c as C, 404, 'Release pipeline not found');
  });
  app.get(`${pbase}/:key/releases`, async (c) => {
    const p = await projectByKey(c.env, c.req.param('p') ?? '');
    if (!p) return apiError(c as C, 404, 'Project not found');
    const rows = await c.env.DB.prepare(`SELECT r.*, f.id AS flag_id FROM flag_releases r JOIN flags f ON f.project_id = r.project_id AND f.key = r.flag_key
      WHERE r.project_id = ? AND r.pipeline_key = ? ORDER BY r.created_at`).bind(p.id, c.req.param('key')).all<any>();
    const items = [];
    for (const r of rows.results as any[]) items.push({ flagKey: r.flag_key, ...(await releaseJson(c.env, r, p.key, r.flag_id)) });
    return c.json({ items, totalCount: items.length });
  });
  app.post(pbase, async (c) => {
    if (!allowed(c as C, 'admin')) return apiError(c as C, 403, 'Only admins can create release pipelines');
    const p = await projectByKey(c.env, c.req.param('p') ?? '');
    if (!p) return apiError(c as C, 404, 'Project not found');
    const b = await body<any>(c as C);
    if (!b || !KEY_RE.test(b.key ?? '')) return apiError(c as C, 400, 'Pipeline key may use letters, numbers, dots, dashes and underscores');
    const err = await validatePhases(c.env, p.id, b.phases);
    if (err) return apiError(c as C, 400, err);
    if (await c.env.DB.prepare('SELECT 1 FROM release_pipelines WHERE project_id = ? AND key = ?').bind(p.id, b.key).first()) return apiError(c as C, 409, 'A pipeline with this key already exists');
    const row = { id: newId(), project_id: p.id, key: b.key, name: b.name || b.key, description: b.description ?? '', phases: JSON.stringify(withIds(b.phases)),
      tags: JSON.stringify(b.tags ?? []), is_default: b.isProjectDefault ? 1 : 0, version: 1, created_at: now() };
    const stmts = [];
    if (row.is_default) stmts.push(c.env.DB.prepare('UPDATE release_pipelines SET is_default = 0 WHERE project_id = ?').bind(p.id));
    stmts.push(c.env.DB.prepare(`INSERT INTO release_pipelines (${Object.keys(row).join(', ')}) VALUES (${Object.keys(row).map(() => '?').join(', ')})`).bind(...Object.values(row)));
    stmts.push(auditStmt(c.env, actorOf(c as C), p.id, null, 'release-pipeline', b.key, 'create', '', undefined, { name: row.name }));
    await c.env.DB.batch(stmts);
    return c.json(await pipelineJson(c.env, row, p.key), 201);
  });
  app.put(`${pbase}/:key`, async (c) => {
    if (!allowed(c as C, 'admin')) return apiError(c as C, 403, 'Only admins can change release pipelines');
    const p = await projectByKey(c.env, c.req.param('p') ?? '');
    const pl = p && await c.env.DB.prepare('SELECT * FROM release_pipelines WHERE project_id = ? AND key = ?').bind(p.id, c.req.param('key')).first<any>();
    if (!p || !pl) return apiError(c as C, 404, 'Release pipeline not found');
    const b = await body<any>(c as C);
    const err = await validatePhases(c.env, p.id, b?.phases);
    if (err) return apiError(c as C, 400, err);
    const phases = JSON.stringify(withIds(b.phases, JSON.parse(pl.phases)));
    await c.env.DB.batch([
      c.env.DB.prepare('UPDATE release_pipelines SET name = ?, description = ?, phases = ?, tags = ?, version = version + 1 WHERE id = ?')
        .bind(b.name || pl.name, b.description ?? pl.description, phases, JSON.stringify(b.tags ?? JSON.parse(pl.tags)), pl.id),
      auditStmt(c.env, actorOf(c as C), p.id, null, 'release-pipeline', pl.key, 'update', '', { name: pl.name }, { name: b.name || pl.name }),
    ]);
    return c.json(await pipelineJson(c.env, await c.env.DB.prepare('SELECT * FROM release_pipelines WHERE id = ?').bind(pl.id).first<any>(), p.key));
  });
  app.delete(`${pbase}/:key`, async (c) => {
    if (!allowed(c as C, 'admin')) return apiError(c as C, 403, 'Only admins can delete release pipelines');
    const p = await projectByKey(c.env, c.req.param('p') ?? '');
    const pl = p && await c.env.DB.prepare('SELECT * FROM release_pipelines WHERE project_id = ? AND key = ?').bind(p.id, c.req.param('key')).first<any>();
    if (!p || !pl) return apiError(c as C, 404, 'Release pipeline not found');
    if (await c.env.DB.prepare('SELECT 1 FROM flag_releases WHERE project_id = ? AND pipeline_key = ?').bind(p.id, pl.key).first()) return apiError(c as C, 400, 'Flags are still in this pipeline');
    await c.env.DB.batch([
      c.env.DB.prepare('DELETE FROM release_pipelines WHERE id = ?').bind(pl.id),
      auditStmt(c.env, actorOf(c as C), p.id, null, 'release-pipeline', pl.key, 'delete', '', { name: pl.name }, null),
    ]);
    return c.body(null, 204);
  });

  // ---- a flag's release ----
  async function flagScope(c: C) {
    const p = await projectByKey(c.env, c.req.param('p') ?? '');
    const f = p && await c.env.DB.prepare('SELECT * FROM flags WHERE project_id = ? AND key = ?').bind(p.id, c.req.param('f')).first<any>();
    return p && f ? { p, f } : null;
  }
  const getRelease = (env: Env, p: any, f: any) => env.DB.prepare('SELECT * FROM flag_releases WHERE project_id = ? AND flag_key = ?').bind(p.id, f.key).first<any>();
  for (const path of ['/api/v2/flags/:p/:f/release', '/api/v2/projects/:p/flags/:f/release']) {
    app.get(path, async (c) => {
      const s = await flagScope(c as C);
      const rel = s && await getRelease(c.env, s.p, s.f);
      return rel ? c.json(await releaseJson(c.env, rel, s!.p.key, s!.f.id)) : apiError(c as C, 404, 'This flag is not in a release pipeline');
    });
    app.delete(path, async (c) => {
      const s = await flagScope(c as C);
      const rel = s && await getRelease(c.env, s.p, s.f);
      if (!s || !rel) return apiError(c as C, 404, 'This flag is not in a release pipeline');
      if (!authorize(c as C, 'writer', ['updateReleasePhaseStatus'], flagRes(s.p, null, s.f))) return apiError(c as C, 403, 'Your role does not allow this');
      await c.env.DB.batch([
        c.env.DB.prepare('DELETE FROM flag_releases WHERE id = ?').bind(rel.id),
        auditStmt(c.env, actorOf(c as C), s.p.id, null, 'flag', s.f.key, 'remove-from-pipeline', '', { pipeline: rel.pipeline_key }, null),
      ]);
      return c.body(null, 204);
    });
  }
  // Adds the flag to a pipeline. Body: { releasePipelineKey, releaseVariationId? }.
  app.put('/api/v2/projects/:p/flags/:f/release', async (c) => {
    const s = await flagScope(c as C);
    if (!s) return apiError(c as C, 404, 'Flag not found');
    if (!authorize(c as C, 'writer', ['createRelease'], flagRes(s.p, null, s.f))) return apiError(c as C, 403, 'Your role does not allow this');
    const b = await body<any>(c as C);
    const pl = await c.env.DB.prepare('SELECT * FROM release_pipelines WHERE project_id = ? AND key = ?').bind(s.p.id, b?.releasePipelineKey ?? '').first<any>();
    if (!pl) return apiError(c as C, 400, 'releasePipelineKey must name a pipeline in this project');
    if (await getRelease(c.env, s.p, s.f)) return apiError(c as C, 409, 'This flag is already in a release pipeline');
    const n = JSON.parse(s.f.variations).length;
    let variation = s.f.default_on ?? 0;
    if (b.releaseVariationId) {
      const i = Array.from({ length: n }, (_, k) => k).find((k) => variationId(s.f.id, k) === b.releaseVariationId);
      if (i === undefined) return apiError(c as C, 400, 'releaseVariationId is not one of this flag\'s variations');
      variation = i;
    }
    const t = now();
    const phases = JSON.parse(pl.phases).map((ph: any) => ({ ...ph, status: 'not_started' }));
    const rel = { id: newId(), project_id: s.p.id, flag_key: s.f.key, pipeline_key: pl.key, release_variation: variation, phases: JSON.stringify(phases), version: 1, created_at: t, updated_at: t };
    await c.env.DB.batch([
      c.env.DB.prepare(`INSERT INTO flag_releases (${Object.keys(rel).join(', ')}) VALUES (${Object.keys(rel).map(() => '?').join(', ')})`).bind(...Object.values(rel)),
      auditStmt(c.env, actorOf(c as C), s.p.id, null, 'flag', s.f.key, 'add-to-pipeline', '', undefined, { pipeline: pl.key, releaseVariation: variation }),
    ]);
    return c.json(await releaseJson(c.env, rel, s.p.key, s.f.id), 201);
  });

  // Starts or completes a phase. Body: { status: "active" | "complete" }.
  async function setPhase(c: C, phaseId: string, status: string) {
    const s = await flagScope(c);
    const rel = s && await getRelease(c.env, s.p, s.f);
    if (!s || !rel) return apiError(c, 404, 'This flag is not in a release pipeline');
    if (!authorize(c, 'writer', ['updateReleasePhaseStatus'], flagRes(s.p, null, s.f))) return apiError(c, 403, 'Your role does not allow this');
    const phases = JSON.parse(rel.phases);
    const i = phases.findIndex((ph: any) => ph.id === phaseId);
    if (i < 0) return apiError(c, 404, 'Phase not found');
    const ph = phases[i];
    const actor = actorOf(c);
    if (status === 'active') {
      if (ph.status !== 'not_started') return apiError(c, 400, 'This phase has already started');
      if (phases.slice(0, i).some((x: any) => x.status !== 'complete')) return apiError(c, 400, 'Complete the earlier phases first');
      for (const a of ph.audiences) {
        const res = await releaseToAudience(c.env, s.p, s.f, rel, a, actor);
        if (!res.ok) return apiError(c, 400, `Could not release to ${a.name}: ${res.error}`);
        if (res.rolloutId) a.rolloutId = res.rolloutId;
      }
      ph.status = 'active'; ph.startedAt = now();
    } else if (status === 'complete') {
      if (ph.status !== 'active') return apiError(c, 400, 'Start this phase before completing it');
      for (const a of ph.audiences) {
        if (!a.rolloutId) continue;
        const r = await c.env.DB.prepare('SELECT status FROM rollouts WHERE id = ?').bind(a.rolloutId).first<any>();
        if (r?.status === 'running') return apiError(c, 400, `The rollout to ${a.name} is still running`);
        if (r?.status === 'rolled_back') return apiError(c, 400, `The rollout to ${a.name} was rolled back; start it again or remove the flag from the pipeline`);
      }
      ph.status = 'complete'; ph.completedAt = now(); ph.completedBy = actor.name;
    } else return apiError(c, 400, 'status must be active or complete');
    await c.env.DB.batch([
      c.env.DB.prepare('UPDATE flag_releases SET phases = ?, version = version + 1, updated_at = ? WHERE id = ?').bind(JSON.stringify(phases), now(), rel.id),
      auditStmt(c.env, actor, s.p.id, null, 'flag', s.f.key, status === 'active' ? 'start-release-phase' : 'complete-release-phase', '', undefined, { pipeline: rel.pipeline_key, phase: ph.name }),
    ]);
    const fresh = await getRelease(c.env, s.p, s.f);
    return c.json(await releaseJson(c.env, fresh, s.p.key, s.f.id));
  }
  app.put('/api/v2/projects/:p/flags/:f/release/phases/:phaseId', async (c) => {
    const b = await body<any>(c as C);
    return setPhase(c as C, c.req.param('phaseId'), String(b?.status ?? ''));
  });
  // LaunchDarkly's older form: JSON Patch `replace /phases/{i}/complete true`.
  app.patch('/api/v2/flags/:p/:f/release', async (c) => {
    const s = await flagScope(c as C);
    const rel = s && await getRelease(c.env, s.p, s.f);
    if (!s || !rel) return apiError(c as C, 404, 'This flag is not in a release pipeline');
    const raw = await body<any>(c as C);
    const ops = Array.isArray(raw) ? raw : raw?.patch;
    if (!Array.isArray(ops)) return apiError(c as C, 400, 'Send a JSON Patch');
    const phases = JSON.parse(rel.phases);
    for (const op of ops) {
      const m = /^\/phases\/(\d+)\/complete$/.exec(op.path ?? '');
      if (!m || op.op !== 'replace' || op.value !== true) return apiError(c as C, 400, 'Only replace /phases/{index}/complete with true is supported');
      const ph = phases[Number(m[1])];
      if (!ph) return apiError(c as C, 400, 'No such phase');
      const res = await setPhase(c as C, ph.id, ph.status === 'not_started' ? 'active' : 'complete');
      if (res.status >= 400) return res;
      if (ph.status === 'not_started') { const r2 = await setPhase(c as C, ph.id, 'complete'); if (r2.status >= 400) return r2; }
    }
    const fresh = await getRelease(c.env, s.p, s.f);
    return c.json(await releaseJson(c.env, fresh, s.p.key, s.f.id));
  });
}

