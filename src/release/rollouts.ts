// Progressive and guarded rollouts. A rollout releases one variation on one flag rule in
// steps (allocation and how long to hold it). A guarded rollout also measures metrics on
// the released and control variations, through an experiment LaunchLightly runs for it, and
// rolls back on its own when a metric gets worse by more than its threshold. The
// environment's hub alarm moves rollouts along.
import type { Hono } from 'hono';
import type { Env, Actor } from '../env';
import { newId, now } from '../crypto';
import { hubFor } from '../sdk/stream';
import { experimentResults } from '../api/experiments';
import { flagRes } from '../api/policy';
import { actorOf, apiError, AppEnv, auditStmt, authorize, body, C, envByKey, projectByKey } from '../api/util';

export interface Stage { allocation: number; durationMillis: number }
export interface RolloutInput {
  kind: 'progressive' | 'guarded'; variation: number; controlVariation?: number; ruleId?: string; contextKind?: string;
  stages?: Stage[]; metrics?: { key: string; regressionThreshold?: number }[]; minSampleSize?: number;
  rollbackOnRegression?: boolean; checkIntervalMillis?: number; releaseId?: string;
}

export const DEFAULT_STAGES: Stage[] = [
  { allocation: 1000, durationMillis: 3600_000 }, { allocation: 5000, durationMillis: 3600_000 }, { allocation: 10000, durationMillis: 3600_000 },
  { allocation: 25000, durationMillis: 3600_000 }, { allocation: 50000, durationMillis: 3600_000 },
];

function serveAt(cfg: any, ruleId: string) {
  return ruleId === 'fallthrough' ? cfg.fallthrough : cfg.rules?.find((r: any) => r.id === ruleId);
}
function setServe(cfg: any, ruleId: string, serve: any) {
  const clean = serve.rollout ? { rollout: serve.rollout } : { variation: serve.variation };
  if (ruleId === 'fallthrough') return { ...cfg, fallthrough: clean };
  return { ...cfg, rules: cfg.rules.map((r: any) => {
    if (r.id !== ruleId) return r;
    const { variation, rollout, ...rest } = r;
    return { ...rest, ...clean };
  }) };
}
function rolloutServe(r: any, allocation: number) {
  return { rollout: {
    kind: r.kind === 'guarded' ? 'experiment' : 'rollout', seed: r.seed, contextKind: r.context_kind, bucketBy: 'key',
    variations: [{ variation: r.variation, weight: allocation }, { variation: r.control_variation, weight: 100000 - allocation }],
  } };
}

export function rolloutJson(r: any, projectKey: string, envKey: string) {
  const stages: Stage[] = JSON.parse(r.steps);
  return {
    _id: r.id, kind: r.kind, status: r.status, flagKey: r.flag_key, environmentKey: envKey, ruleId: r.rule_id,
    variation: r.variation, controlVariation: r.control_variation, contextKind: r.context_kind, stages,
    currentStage: r.status === 'running' ? r.step_index : null,
    currentAllocation: r.status === 'running' ? stages[r.step_index]?.allocation ?? 100000 : null,
    stageStartedAt: r.step_started_at, nextCheckAt: r.status === 'running' ? r.next_at : null,
    metrics: JSON.parse(r.metrics), minSampleSize: r.min_sample_size, rollbackOnRegression: !!r.rollback_on_regression,
    result: r.result ? JSON.parse(r.result) : undefined, releaseId: r.release_id ?? undefined,
    createdAt: r.created_at, updatedAt: r.updated_at,
    _links: { self: { href: `/api/v2/projects/${projectKey}/flags/${r.flag_key}/environments/${envKey}/rollouts/${r.id}`, type: 'application/json' } },
  };
}

/** Starts a rollout. Returns the new row or an error message with a status. */
export async function startRollout(env: Env, p: any, e: any, flagKey: string, input: RolloutInput, actor: Actor):
  Promise<{ ok: true; row: any } | { ok: false; status: number; error: string }> {
  const err = (status: number, error: string) => ({ ok: false as const, status, error });
  const fe = await env.DB.prepare(`SELECT f.variations, f.default_off, f.kind, fe.config, fe.version FROM flags f JOIN flag_envs fe ON fe.flag_id = f.id
    WHERE f.project_id = ? AND f.key = ? AND fe.env_id = ?`).bind(p.id, flagKey, e.id).first<any>();
  if (!fe) return err(404, 'Flag not found');
  const n = JSON.parse(fe.variations).length;
  const cfg = JSON.parse(fe.config);
  const ruleId = input.ruleId ?? 'fallthrough';
  const previous = serveAt(cfg, ruleId);
  if (!previous) return err(400, 'No such rule');
  // Control is what people get now: the off variation while the flag is off, else what the rule serves.
  const fallbackControl = Number.isInteger(cfg.offVariation) ? cfg.offVariation : fe.default_off ?? (fe.kind === 'boolean' ? 1 : 0);
  let control = input.controlVariation ?? (cfg.on && Number.isInteger(previous.variation) ? previous.variation : fallbackControl);
  if (input.controlVariation === undefined && control === input.variation) control = fallbackControl;
  if (!Number.isInteger(input.variation) || input.variation < 0 || input.variation >= n) return err(400, 'variation is out of range');
  if (!Number.isInteger(control) || control < 0 || control >= n || control === input.variation) return err(400, 'controlVariation must be another variation');
  if (!['progressive', 'guarded'].includes(input.kind)) return err(400, 'kind must be progressive or guarded');
  const stages = input.stages?.length ? input.stages : DEFAULT_STAGES;
  for (const s of stages) {
    if (!Number.isInteger(s.allocation) || s.allocation <= 0 || s.allocation > 100000) return err(400, 'Each stage needs an allocation from 1 to 100000');
    if (!Number.isFinite(s.durationMillis) || s.durationMillis < 0) return err(400, 'Each stage needs a durationMillis');
  }
  const metrics = (input.metrics ?? []).map((m) => ({ key: String(m.key), regressionThreshold: typeof m.regressionThreshold === 'number' ? m.regressionThreshold : 0.05 }));
  if (input.kind === 'guarded') {
    if (!metrics.length) return err(400, 'A guarded rollout needs at least one metric');
    for (const m of metrics) {
      if (!(await env.DB.prepare('SELECT 1 FROM metrics WHERE project_id = ? AND key = ?').bind(p.id, m.key).first())) return err(400, `Metric ${m.key} not found`);
    }
  }
  if (await env.DB.prepare("SELECT 1 FROM rollouts WHERE env_id = ? AND flag_key = ? AND status = 'running'").bind(e.id, flagKey).first()) {
    return err(400, 'A rollout is already running on this flag here');
  }
  if (await env.DB.prepare("SELECT 1 FROM experiments WHERE env_id = ? AND flag_key = ? AND status = 'running'").bind(e.id, flagKey).first()) {
    return err(400, 'An experiment is running on this flag here');
  }
  const t = now();
  const row: any = {
    id: newId(), env_id: e.id, flag_key: flagKey, rule_id: ruleId, kind: input.kind, variation: input.variation, control_variation: control,
    context_kind: input.contextKind ?? 'user', seed: Math.floor(Math.random() * 2 ** 31), steps: JSON.stringify(stages), step_index: 0, step_started_at: t,
    metrics: JSON.stringify(metrics), min_sample_size: Math.max(1, Math.floor(input.minSampleSize ?? 100)),
    rollback_on_regression: input.rollbackOnRegression === false ? 0 : 1, check_interval_ms: Math.max(1000, Math.floor(input.checkIntervalMillis ?? 60_000)),
    status: 'running', previous_serve: JSON.stringify(!cfg.on ? { variation: control } : previous.rollout ? { rollout: previous.rollout } : { variation: previous.variation }),
    experiment_id: null, result: null, next_at: null, release_id: input.releaseId ?? null, created_by: actor.name, created_at: t, updated_at: t,
  };
  row.next_at = nextAt(row);
  const res = await hubFor(env, e.id).updateFlagEnv(e.id, flagKey, setServe({ ...cfg, on: true }, ruleId, rolloutServe(row, stages[0].allocation)), fe.version, actor,
    `Started a ${input.kind} rollout of variation ${input.variation + 1}`, 'start-rollout');
  if (!res.ok) return err((res as any).status, (res as any).error);
  const stmts = [];
  if (input.kind === 'guarded') {
    row.experiment_id = newId();
    stmts.push(env.DB.prepare(`INSERT INTO experiments (id, env_id, key, name, description, flag_key, rule_id, context_kind, treatments, metric_keys, status, iteration,
        previous_serve, started_at, created_at, updated_at, managed_by) VALUES (?, ?, ?, ?, '', ?, ?, ?, ?, ?, 'running', 1, ?, ?, ?, ?, 'guarded-rollout')`)
      .bind(row.experiment_id, e.id, `guarded-${row.id}`, `Guarded rollout of ${flagKey}`, flagKey, ruleId, row.context_kind,
        JSON.stringify([{ name: 'Control', variation: control, allocation: 100000 - stages[0].allocation, baseline: true }, { name: 'Release', variation: input.variation, allocation: stages[0].allocation, baseline: false }]),
        JSON.stringify(metrics.map((m) => m.key)), row.previous_serve, t, t, t));
  }
  const cols = Object.keys(row);
  stmts.push(env.DB.prepare(`INSERT INTO rollouts (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).bind(...cols.map((k) => row[k])));
  await env.DB.batch(stmts);
  await hubFor(env, e.id).scheduleChanged(e.id);
  return { ok: true, row };
}

function nextAt(r: any): number {
  const stages: Stage[] = JSON.parse(r.steps);
  const stepEnd = r.step_started_at + (stages[r.step_index]?.durationMillis ?? 0);
  return r.kind === 'guarded' ? Math.min(stepEnd, Date.now() + r.check_interval_ms) : stepEnd;
}

/** Called from the hub's alarm: checks guarded metrics and moves due rollouts on. */
export async function runDueRollouts(env: Env, envId: string, update: (flagKey: string, cfg: any, comment: string, action: string) => Promise<boolean>): Promise<void> {
  const due = await env.DB.prepare("SELECT * FROM rollouts WHERE env_id = ? AND status = 'running' AND next_at <= ?").bind(envId, now() + 50).all<any>();
  for (const r of due.results as any[]) {
    const fe = await env.DB.prepare(`SELECT fe.config FROM flag_envs fe JOIN flags f ON f.id = fe.flag_id JOIN environments e ON e.id = fe.env_id
      WHERE fe.env_id = ? AND f.key = ? AND f.project_id = e.project_id`).bind(envId, r.flag_key).first<any>();
    if (!fe) { await finish(env, r, 'stopped', { reason: 'The flag was deleted' }); continue; }
    const cfg = JSON.parse(fe.config);
    if (r.kind === 'guarded') {
      const regression = await findRegression(env, r);
      if (regression) {
        const pct = Math.round(regression.worseBy * 1000) / 10;
        if (r.rollback_on_regression) {
          await update(r.flag_key, setServe(cfg, r.rule_id, JSON.parse(r.previous_serve)), `Guarded rollout rolled back: ${regression.metric} got ${pct}% worse`, 'rollback-rollout');
          await finish(env, r, 'rolled_back', regression);
          continue;
        }
        if (!r.result) await env.DB.prepare('UPDATE rollouts SET result = ? WHERE id = ?').bind(JSON.stringify({ ...regression, rolledBack: false }), r.id).run();
      }
    }
    const stages: Stage[] = JSON.parse(r.steps);
    if (now() + 50 >= r.step_started_at + stages[r.step_index].durationMillis) {
      const next = r.step_index + 1;
      if (next >= stages.length) {
        await update(r.flag_key, setServe(cfg, r.rule_id, { variation: r.variation }), `Rollout finished: variation ${r.variation + 1} now serves everyone`, 'complete-rollout');
        await finish(env, r, 'completed', r.result ? JSON.parse(r.result) : null);
        continue;
      }
      await update(r.flag_key, setServe(cfg, r.rule_id, rolloutServe(r, stages[next].allocation)), `Rollout moved to ${stages[next].allocation / 1000}%`, 'advance-rollout');
      r.step_index = next;
      r.step_started_at = now();
    }
    r.next_at = nextAt(r);
    await env.DB.prepare('UPDATE rollouts SET step_index = ?, step_started_at = ?, next_at = ?, updated_at = ? WHERE id = ?')
      .bind(r.step_index, r.step_started_at, r.next_at, now(), r.id).run();
  }
}

async function finish(env: Env, r: any, status: string, result: unknown) {
  const stmts = [env.DB.prepare('UPDATE rollouts SET status = ?, result = ?, next_at = NULL, updated_at = ? WHERE id = ?').bind(status, result ? JSON.stringify(result) : null, now(), r.id)];
  if (r.experiment_id) stmts.push(env.DB.prepare("UPDATE experiments SET status = 'stopped', stopped_at = ?, winner_variation = ?, updated_at = ? WHERE id = ?")
    .bind(now(), status === 'completed' ? r.variation : null, now(), r.experiment_id));
  await env.DB.batch(stmts);
}

/** A metric that is worse for the released variation than for control, with at least 95% probability, by more than its threshold. */
async function findRegression(env: Env, r: any) {
  if (!r.experiment_id) return null;
  const x = await env.DB.prepare('SELECT * FROM experiments WHERE id = ?').bind(r.experiment_id).first<any>();
  if (!x) return null;
  for (const m of JSON.parse(r.metrics) as { key: string; regressionThreshold: number }[]) {
    const res = await experimentResults(env, x, m.key, x.iteration);
    if (!res) continue;
    const control = res.treatments.find((t: any) => t.baseline);
    const rel = res.treatments.find((t: any) => !t.baseline);
    if (!control || !rel || control.n < r.min_sample_size || rel.n < r.min_sample_size || !rel.relativeDifference) continue;
    const lowerIsBetter = (res.metric as any).successCriteria === 'LowerThanBaseline';
    const worseBy = lowerIsBetter ? rel.relativeDifference.median : -rel.relativeDifference.median;
    const probabilityWorse = 1 - (rel.probabilityToBeatBaseline ?? 0);
    if (probabilityWorse >= 0.95 && worseBy > m.regressionThreshold) {
      return { metric: m.key, worseBy, probabilityWorse, control: { n: control.n, rate: control.conversionRate ?? control.mean }, release: { n: rel.n, rate: rel.conversionRate ?? rel.mean }, at: now() };
    }
  }
  return null;
}

/** Stops a running rollout, serving the control variation, the released one, or what it serves now. */
export async function stopRollout(env: Env, r: any, serve: 'control' | 'release' | 'current', actor: Actor) {
  const fe = await env.DB.prepare(`SELECT fe.config, fe.version FROM flag_envs fe JOIN flags f ON f.id = fe.flag_id JOIN environments e ON e.id = fe.env_id
    WHERE fe.env_id = ? AND f.key = ? AND f.project_id = e.project_id`).bind(r.env_id, r.flag_key).first<any>();
  if (fe && serve !== 'current') {
    const cfg = JSON.parse(fe.config);
    const res = await hubFor(env, r.env_id).updateFlagEnv(r.env_id, r.flag_key, setServe(cfg, r.rule_id, { variation: serve === 'release' ? r.variation : r.control_variation }),
      fe.version, actor, `Stopped the rollout and served the ${serve === 'release' ? 'released' : 'control'} variation`, 'stop-rollout');
    if (!res.ok) return res;
  }
  await finish(env, r, 'stopped', r.result ? JSON.parse(r.result) : { stoppedBy: actor.name, served: serve });
  await hubFor(env, r.env_id).scheduleChanged(r.env_id);
  return { ok: true as const };
}

export function registerRolloutRoutes(app: Hono<AppEnv>) {
  const base = '/api/v2/projects/:p/flags/:f/environments/:e/rollouts';
  async function scope(c: C) {
    const p = await projectByKey(c.env, c.req.param('p') ?? '');
    const e = p && await envByKey(c.env, p.id, c.req.param('e') ?? '');
    const f = p && await c.env.DB.prepare('SELECT * FROM flags WHERE project_id = ? AND key = ?').bind(p.id, c.req.param('f')).first<any>();
    return p && e && f ? { p, e, f } : null;
  }
  app.get(base, async (c) => {
    const s = await scope(c as C);
    if (!s) return apiError(c as C, 404, 'Flag or environment not found');
    const rows = await c.env.DB.prepare('SELECT * FROM rollouts WHERE env_id = ? AND flag_key = ? ORDER BY created_at DESC LIMIT 50').bind(s.e.id, s.f.key).all<any>();
    return c.json({ items: rows.results.map((r) => rolloutJson(r, s.p.key, s.e.key)) });
  });
  app.get(`${base}/:id`, async (c) => {
    const s = await scope(c as C);
    const r = s && await c.env.DB.prepare('SELECT * FROM rollouts WHERE id = ? AND env_id = ?').bind(c.req.param('id'), s.e.id).first<any>();
    if (!s || !r) return apiError(c as C, 404, 'Rollout not found');
    const out: any = rolloutJson(r, s.p.key, s.e.key);
    if (r.experiment_id) {
      const x = await c.env.DB.prepare('SELECT * FROM experiments WHERE id = ?').bind(r.experiment_id).first<any>();
      if (x) out.metricResults = await Promise.all(JSON.parse(r.metrics).map((m: any) => experimentResults(c.env, x, m.key, x.iteration)));
    }
    return c.json(out);
  });
  app.post(base, async (c) => {
    const s = await scope(c as C);
    if (!s) return apiError(c as C, 404, 'Flag or environment not found');
    if (!authorize(c as C, 'writer', ['updateFallthrough', 'updateRules', 'updateOn'], flagRes(s.p, s.e, s.f))) return apiError(c as C, 403, 'Your role does not allow rollouts on this flag here');
    const b = await body<RolloutInput>(c as C);
    if (!b) return apiError(c as C, 400, 'Send the rollout as JSON');
    const res = await startRollout(c.env, s.p, s.e, s.f.key, b, actorOf(c as C));
    if (!res.ok) return apiError(c as C, res.status, res.error);
    return c.json(rolloutJson(res.row, s.p.key, s.e.key), 201);
  });
  app.post(`${base}/:id/stop`, async (c) => {
    const s = await scope(c as C);
    const r = s && await c.env.DB.prepare('SELECT * FROM rollouts WHERE id = ? AND env_id = ?').bind(c.req.param('id'), s.e.id).first<any>();
    if (!s || !r) return apiError(c as C, 404, 'Rollout not found');
    if (r.status !== 'running') return apiError(c as C, 400, 'This rollout is not running');
    if (!authorize(c as C, 'writer', ['updateFallthrough', 'updateRules'], flagRes(s.p, s.e, s.f))) return apiError(c as C, 403, 'Your role does not allow this');
    const b = await body<{ serve?: 'control' | 'release' | 'current' }>(c as C);
    const res = await stopRollout(c.env, r, b?.serve ?? 'control', actorOf(c as C));
    if (!res.ok) return apiError(c as C, (res as any).status, (res as any).error);
    await c.env.DB.batch([auditStmt(c.env, actorOf(c as C), s.p.id, s.e.id, 'flag', s.f.key, 'stop-rollout', '', undefined, { rollout: r.id, served: b?.serve ?? 'control' })]);
    return c.json(rolloutJson(await c.env.DB.prepare('SELECT * FROM rollouts WHERE id = ?').bind(r.id).first<any>(), s.p.key, s.e.key));
  });
}
