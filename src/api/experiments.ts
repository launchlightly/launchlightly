import type { Hono } from 'hono';
import type { Env } from '../env';
import { newId, now } from '../crypto';
import { hubFor } from '../sdk/stream';
import { analyse } from '../stats';
import { actorOf, allowed, apiError, AppEnv, auditStmt, body, C, envByKey, KEY_RE, projectByKey } from './util';

// Metrics, and experiments on one flag rule. Starting an experiment changes that rule to
// a rollout of kind "experiment", so LaunchDarkly's SDKs mark those evaluations
// `inExperiment` and send full feature events; src/sdk/events.ts turns those into
// exposures, and custom, page view and click events into conversions.

const KINDS = ['custom', 'pageview', 'click'];
const CRITERIA = ['HigherThanBaseline', 'LowerThanBaseline'];

function metricJson(m: any) {
  return {
    _id: m.id, key: m.key, name: m.name, description: m.description, kind: m.kind,
    eventKey: m.kind === 'custom' ? m.event_key : undefined, isNumeric: !!m.is_numeric, unit: m.unit,
    successCriteria: m.success_criteria, urls: JSON.parse(m.urls), selector: m.selector ?? undefined,
    tags: JSON.parse(m.tags), creationDate: m.created_at, lastModified: { date: new Date(m.updated_at).toISOString() },
    // LaunchDarkly's MetricRep fields.
    _versionId: String(m.updated_at), _creationDate: m.created_at, _links: { self: { href: `/api/v2/metrics/${m.project_key ?? ''}/${m.key}`, type: 'application/json' } },
    dataSource: { key: 'launchdarkly-sdk', _name: 'SDK events' }, experimentCount: 0, isActive: true, randomizationUnits: ['user'],
    unitAggregationType: 'average', analysisType: 'mean', eventDefault: { disabled: false, value: 0 },
  };
}

function experimentJson(x: any) {
  return {
    ...(x.holdout_key ? { holdoutKey: x.holdout_key } : {}),
    _id: x.id, key: x.key, name: x.name, description: x.description, hypothesis: x.hypothesis,
    flagKey: x.flag_key, ruleId: x.rule_id, randomizationUnit: x.context_kind, treatments: JSON.parse(x.treatments),
    metrics: JSON.parse(x.metric_keys), primaryMetric: JSON.parse(x.metric_keys)[0], status: x.status, iteration: x.iteration,
    startedAt: x.started_at ?? undefined, stoppedAt: x.stopped_at ?? undefined, winnerVariation: x.winner_variation ?? undefined,
    creationDate: x.created_at, lastModified: x.updated_at,
  };
}

// ---- running experiments, for event processing (cached briefly per isolate) ----

export interface RunningExperiment { id: string; iteration: number; flagKey: string; contextKind: string; metrics: { key: string; eventKey: string }[] }
const runningMemo = new Map<string, { until: number; items: RunningExperiment[] }>();

export function forgetRunning(envId: string) { runningMemo.delete(envId); }

export async function runningExperiments(env: Env, envId: string): Promise<RunningExperiment[]> {
  const hit = runningMemo.get(envId);
  if (hit && hit.until > Date.now()) return hit.items;
  const rows = await env.DB.prepare(`SELECT x.id, x.iteration, x.flag_key, x.context_kind, x.metric_keys, e.project_id FROM experiments x
    JOIN environments e ON e.id = x.env_id WHERE x.env_id = ? AND x.status = 'running'`).bind(envId).all<any>();
  const items: RunningExperiment[] = [];
  for (const r of rows.results) {
    const keys: string[] = JSON.parse(r.metric_keys);
    const ms = keys.length ? await env.DB.prepare(`SELECT key, kind, event_key FROM metrics WHERE project_id = ? AND key IN (SELECT value FROM json_each(?))`)
      .bind(r.project_id, JSON.stringify(keys)).all<any>() : { results: [] as any[] };
    items.push({ id: r.id, iteration: r.iteration, flagKey: r.flag_key, contextKind: r.context_kind,
      metrics: ms.results.map((m: any) => ({ key: m.key, eventKey: m.kind === 'custom' ? m.event_key : m.key })) });
  }
  runningMemo.set(envId, { until: Date.now() + 10_000, items });
  return items;
}

// ---- helpers ----

async function projectOr404(c: C) {
  const p = await projectByKey(c.env, c.req.param('p')!);
  return p ?? null;
}

async function envOr404(c: C) {
  const p = await projectOr404(c);
  const e = p && await envByKey(c.env, p.id, c.req.param('e')!);
  return e ? { p, e } : null;
}

function validMetric(b: any): string | null {
  if (!KINDS.includes(b.kind)) return 'kind must be custom, pageview or click';
  if (b.kind === 'custom' && !b.eventKey) return 'Custom metrics need an eventKey (the key your code passes to track())';
  if (b.kind !== 'custom' && (!Array.isArray(b.urls) || b.urls.length === 0)) return 'Page view and click metrics need at least one URL rule';
  if (b.kind === 'click' && !b.selector) return 'Click metrics need a CSS selector';
  if (b.successCriteria && !CRITERIA.includes(b.successCriteria)) return 'successCriteria must be HigherThanBaseline or LowerThanBaseline';
  for (const u of b.urls ?? []) {
    if (!['exact', 'canonical', 'substring', 'regex'].includes(u.kind)) return 'URL rule kind must be exact, canonical, substring or regex';
    if (u.kind === 'regex') { try { new RegExp(u.pattern); } catch { return `Invalid regex ${u.pattern}`; } }
  }
  return null;
}

/** Where in the targeting the experiment runs. */
function serveAt(cfg: any, ruleId: string) {
  if (ruleId === 'fallthrough') return cfg.fallthrough;
  return cfg.rules.find((r: any) => r.id === ruleId);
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

async function flagEnv(c: C, projectId: string, envId: string, flagKey: string) {
  return c.env.DB.prepare(`SELECT f.variations, fe.config, fe.version FROM flags f JOIN flag_envs fe ON fe.flag_id = f.id
    WHERE f.project_id = ? AND f.key = ? AND fe.env_id = ?`).bind(projectId, flagKey, envId).first<any>();
}

export async function experimentResults(env: Env, x: any, metricKey: string, iteration: number) {
  const projectId = (await env.DB.prepare('SELECT project_id FROM environments WHERE id = ?').bind(x.env_id).first<any>())?.project_id;
  const m = await env.DB.prepare('SELECT * FROM metrics WHERE project_id = ? AND key = ?').bind(projectId, metricKey).first<any>();
  if (!m) return null;
  const rows = await env.DB.prepare(`SELECT x.variation, COUNT(*) AS exposures, COUNT(c.context_key) AS converted,
      COALESCE(SUM(c.sum), 0) AS sum, COALESCE(SUM(c.sum * c.sum), 0) AS sum_sq, COALESCE(SUM(c.count), 0) AS events
    FROM exp_exposures x LEFT JOIN exp_conversions c ON c.experiment_id = x.experiment_id AND c.iteration = x.iteration
      AND c.context_key = x.context_key AND c.metric_key = ?
    WHERE x.experiment_id = ? AND x.iteration = ? GROUP BY x.variation`).bind(metricKey, x.id, iteration).all<any>();
  const by = new Map(rows.results.map((r: any) => [r.variation, r]));
  const numeric = !!m.is_numeric;
  const treatments: any[] = JSON.parse(x.treatments);
  // Numeric metrics average over contexts that sent the event (LaunchDarkly's default);
  // conversion metrics count converted contexts out of all exposed ones.
  const arms = treatments.map((t) => {
    const r: any = by.get(t.variation) ?? { exposures: 0, converted: 0, sum: 0, sum_sq: 0, events: 0 };
    return { variation: t.variation, name: t.name, baseline: !!t.baseline, n: numeric ? r.converted : r.exposures,
      conversions: r.converted, sum: r.sum, sumSq: r.sum_sq, exposures: r.exposures, events: r.events };
  });
  const analysed = analyse(arms, numeric, m.success_criteria === 'LowerThanBaseline');
  return {
    metric: metricJson(m), iteration,
    treatments: analysed.map((a, i) => ({ ...a, exposures: (arms[i] as any).exposures, events: (arms[i] as any).events })),
  };
}

export function registerExperimentRoutes(app: Hono<AppEnv>) {
  // ---- metrics ----
  app.get('/api/v2/metrics/:p', async (c) => {
    const p = await projectOr404(c as C);
    if (!p) return apiError(c as C, 404, 'Project not found');
    const rows = await c.env.DB.prepare('SELECT * FROM metrics WHERE project_id = ? ORDER BY created_at DESC').bind(p.id).all<any>();
    const items = rows.results.map(metricJson);
    return c.json({ items, totalCount: items.length });
  });

  app.get('/api/v2/metrics/:p/:m', async (c) => {
    const p = await projectOr404(c as C);
    const m = p && await c.env.DB.prepare('SELECT * FROM metrics WHERE project_id = ? AND key = ?').bind(p.id, c.req.param('m')).first<any>();
    return m ? c.json(metricJson(m)) : apiError(c as C, 404, 'Metric not found');
  });

  app.post('/api/v2/metrics/:p', async (c) => {
    if (!allowed(c as C, 'writer')) return apiError(c as C, 403, 'Readers cannot create metrics');
    const p = await projectOr404(c as C);
    if (!p) return apiError(c as C, 404, 'Project not found');
    const b = await body<any>(c as C);
    if (!b || !KEY_RE.test(b.key ?? '')) return apiError(c as C, 400, 'Metric key may use letters, numbers, dots, dashes and underscores');
    const err = validMetric(b);
    if (err) return apiError(c as C, 400, err);
    if (await c.env.DB.prepare('SELECT 1 FROM metrics WHERE project_id = ? AND key = ?').bind(p.id, b.key).first()) return apiError(c as C, 409, 'A metric with this key already exists');
    const row = {
      id: newId(), project_id: p.id, key: b.key, name: b.name || b.key, description: b.description ?? '', kind: b.kind,
      event_key: b.kind === 'custom' ? b.eventKey : null, is_numeric: b.isNumeric ? 1 : 0, unit: b.unit ?? '',
      success_criteria: b.successCriteria ?? 'HigherThanBaseline', urls: JSON.stringify(b.urls ?? []), selector: b.selector ?? null,
      tags: JSON.stringify(b.tags ?? []), created_at: now(), updated_at: now(),
    };
    await c.env.DB.batch([
      c.env.DB.prepare(`INSERT INTO metrics (${Object.keys(row).join(', ')}) VALUES (${Object.keys(row).map(() => '?').join(', ')})`).bind(...Object.values(row)),
      auditStmt(c.env, actorOf(c as C), p.id, null, 'metric', b.key, 'create', '', undefined, metricJson(row)),
    ]);
    return c.json(metricJson(row), 201);
  });

  app.patch('/api/v2/metrics/:p/:m', async (c) => {
    if (!allowed(c as C, 'writer')) return apiError(c as C, 403, 'Readers cannot change metrics');
    const p = await projectOr404(c as C);
    const m = p && await c.env.DB.prepare('SELECT * FROM metrics WHERE project_id = ? AND key = ?').bind(p.id, c.req.param('m')).first<any>();
    if (!m) return apiError(c as C, 404, 'Metric not found');
    const raw = await body<any>(c as C);
    // Plain fields, or JSON Patch replace ops on top-level fields.
    const b: any = { ...metricJson(m) };
    const ops = Array.isArray(raw) ? raw : Array.isArray(raw?.patch) ? raw.patch : null;
    if (ops) for (const op of ops) { if (op.op === 'replace' || op.op === 'add') b[String(op.path).replace(/^\//, '')] = op.value; }
    else Object.assign(b, raw ?? {});
    const err = validMetric(b);
    if (err) return apiError(c as C, 400, err);
    const next = { ...m, name: b.name, description: b.description ?? '', event_key: b.kind === 'custom' ? b.eventKey : null, is_numeric: b.isNumeric ? 1 : 0,
      unit: b.unit ?? '', success_criteria: b.successCriteria, urls: JSON.stringify(b.urls ?? []), selector: b.selector ?? null, tags: JSON.stringify(b.tags ?? []), kind: b.kind, updated_at: now() };
    await c.env.DB.batch([
      c.env.DB.prepare(`UPDATE metrics SET name = ?, description = ?, kind = ?, event_key = ?, is_numeric = ?, unit = ?, success_criteria = ?, urls = ?, selector = ?, tags = ?, updated_at = ? WHERE id = ?`)
        .bind(next.name, next.description, next.kind, next.event_key, next.is_numeric, next.unit, next.success_criteria, next.urls, next.selector, next.tags, next.updated_at, m.id),
      auditStmt(c.env, actorOf(c as C), p.id, null, 'metric', m.key, 'update', '', metricJson(m), metricJson(next)),
    ]);
    return c.json(metricJson(next));
  });

  app.delete('/api/v2/metrics/:p/:m', async (c) => {
    if (!allowed(c as C, 'writer')) return apiError(c as C, 403, 'Readers cannot delete metrics');
    const p = await projectOr404(c as C);
    const m = p && await c.env.DB.prepare('SELECT * FROM metrics WHERE project_id = ? AND key = ?').bind(p.id, c.req.param('m')).first<any>();
    if (!m) return apiError(c as C, 404, 'Metric not found');
    const used = await c.env.DB.prepare(`SELECT x.key FROM experiments x JOIN environments e ON e.id = x.env_id
      WHERE e.project_id = ? AND x.status = 'running' AND EXISTS (SELECT 1 FROM json_each(x.metric_keys) WHERE value = ?)`).bind(p.id, m.key).first<any>();
    if (used) return apiError(c as C, 400, `Experiment ${used.key} is measuring this metric`);
    await c.env.DB.batch([
      c.env.DB.prepare('DELETE FROM metrics WHERE id = ?').bind(m.id),
      auditStmt(c.env, actorOf(c as C), p.id, null, 'metric', m.key, 'delete', '', metricJson(m), null),
    ]);
    return c.body(null, 204);
  });

  // ---- experiments ----
  const base = '/api/v2/projects/:p/environments/:e/experiments';

  app.get(base, async (c) => {
    const r = await envOr404(c as C);
    if (!r) return apiError(c as C, 404, 'Environment not found');
    const rows = await c.env.DB.prepare('SELECT * FROM experiments WHERE env_id = ? AND managed_by IS NULL ORDER BY created_at DESC').bind(r.e.id).all<any>();
    const items = rows.results.map(experimentJson);
    return c.json({ items, totalCount: items.length });
  });

  app.get(`${base}/:x`, async (c) => {
    const r = await envOr404(c as C);
    const x = r && await c.env.DB.prepare('SELECT * FROM experiments WHERE env_id = ? AND key = ?').bind(r.e.id, c.req.param('x')).first<any>();
    return x ? c.json(experimentJson(x)) : apiError(c as C, 404, 'Experiment not found');
  });

  const checkDesign = async (c: C, r: { p: any; e: any }, b: any): Promise<string | null> => {
    const fe = await flagEnv(c, r.p.id, r.e.id, b.flagKey ?? '');
    if (!fe) return 'Flag not found';
    const n = JSON.parse(fe.variations).length;
    const cfg = JSON.parse(fe.config);
    if (!serveAt(cfg, b.ruleId ?? 'fallthrough')) return `The flag has no rule ${b.ruleId} in this environment`;
    const ts = b.treatments;
    if (!Array.isArray(ts) || ts.length < 2) return 'An experiment needs at least two treatments';
    if (ts.filter((t: any) => t.baseline).length !== 1) return 'Mark exactly one treatment as the baseline';
    const vars = new Set<number>();
    let sum = 0;
    for (const t of ts) {
      if (!Number.isInteger(t.variation) || t.variation < 0 || t.variation >= n) return `Treatment ${t.name}: variation must be 0 to ${n - 1}`;
      if (vars.has(t.variation)) return 'Each treatment must serve a different variation';
      vars.add(t.variation);
      const a = Math.round(Number(t.allocationPercent ?? t.allocation / 1000) * 1000);
      if (!Number.isFinite(a) || a <= 0) return `Treatment ${t.name}: allocation must be above 0%`;
      sum += a;
    }
    if (sum > 100000) return 'Allocations add up to more than 100%';
    const metrics: string[] = b.metrics;
    if (!Array.isArray(metrics) || !metrics.length) return 'Pick at least one metric';
    const found = await c.env.DB.prepare('SELECT COUNT(*) AS n FROM metrics WHERE project_id = ? AND key IN (SELECT value FROM json_each(?))')
      .bind(r.p.id, JSON.stringify(metrics)).first<any>();
    if (found.n !== new Set(metrics).size) return 'A metric does not exist';
    return null;
  };

  const normalise = (b: any) => {
    const metrics = [...new Set<string>([b.primaryMetric, ...(b.metrics ?? [])].filter(Boolean))];
    const treatments = b.treatments.map((t: any) => ({ name: t.name || `Variation ${t.variation + 1}`, variation: t.variation,
      allocation: Math.round(Number(t.allocationPercent ?? t.allocation / 1000) * 1000), baseline: !!t.baseline }));
    return { metrics, treatments };
  };

  app.post(base, async (c) => {
    if (!allowed(c as C, 'writer')) return apiError(c as C, 403, 'Readers cannot create experiments');
    const r = await envOr404(c as C);
    if (!r) return apiError(c as C, 404, 'Environment not found');
    const b = await body<any>(c as C);
    if (!b || !KEY_RE.test(b.key ?? '')) return apiError(c as C, 400, 'Experiment key may use letters, numbers, dots, dashes and underscores');
    if (b.primaryMetric && !(b.metrics ?? []).includes(b.primaryMetric)) b.metrics = [b.primaryMetric, ...(b.metrics ?? [])];
    const err = await checkDesign(c as C, r, b);
    if (err) return apiError(c as C, 400, err);
    if (await c.env.DB.prepare('SELECT 1 FROM experiments WHERE env_id = ? AND key = ?').bind(r.e.id, b.key).first()) return apiError(c as C, 409, 'An experiment with this key already exists');
    const { metrics, treatments } = normalise(b);
    const row = {
      id: newId(), env_id: r.e.id, key: b.key, name: b.name || b.key, description: b.description ?? '', hypothesis: b.hypothesis ?? '',
      flag_key: b.flagKey, rule_id: b.ruleId ?? 'fallthrough', context_kind: b.randomizationUnit ?? 'user', treatments: JSON.stringify(treatments),
      metric_keys: JSON.stringify(metrics), status: 'not_started', iteration: 0, created_at: now(), updated_at: now(),
      holdout_key: null as string | null,
    };
    const hk = b.holdoutKey ?? b.holdoutId;
    if (hk) {
      const h = await c.env.DB.prepare("SELECT key FROM holdouts WHERE env_id = ? AND (key = ? OR id = ?) AND status = 'enabled'").bind(r.e.id, hk, hk).first<any>();
      if (!h) return apiError(c as C, 400, 'Holdout not found in this environment');
      row.holdout_key = h.key;
    }
    await c.env.DB.batch([
      c.env.DB.prepare(`INSERT INTO experiments (${Object.keys(row).join(', ')}) VALUES (${Object.keys(row).map(() => '?').join(', ')})`).bind(...Object.values(row)),
      auditStmt(c.env, actorOf(c as C), r.p.id, r.e.id, 'experiment', b.key, 'create', '', undefined, experimentJson(row)),
    ]);
    return c.json(experimentJson(row), 201);
  });

  app.patch(`${base}/:x`, async (c) => {
    if (!allowed(c as C, 'writer')) return apiError(c as C, 403, 'Readers cannot change experiments');
    const r = await envOr404(c as C);
    const x = r && await c.env.DB.prepare('SELECT * FROM experiments WHERE env_id = ? AND key = ?').bind(r.e.id, c.req.param('x')).first<any>();
    if (!x) return apiError(c as C, 404, 'Experiment not found');
    const b = { ...experimentJson(x), ...(await body<any>(c as C)) };
    const designChange = ['flagKey', 'ruleId', 'treatments', 'metrics', 'primaryMetric', 'randomizationUnit'].some((k) => JSON.stringify(b[k]) !== JSON.stringify((experimentJson(x) as any)[k]));
    if (designChange && x.status === 'running') return apiError(c as C, 400, 'Stop the experiment before changing its design');
    if (designChange) {
      const err = await checkDesign(c as C, r!, b);
      if (err) return apiError(c as C, 400, err);
    }
    const { metrics, treatments } = normalise(b);
    await c.env.DB.batch([
      c.env.DB.prepare(`UPDATE experiments SET name = ?, description = ?, hypothesis = ?, flag_key = ?, rule_id = ?, context_kind = ?, treatments = ?, metric_keys = ?, updated_at = ? WHERE id = ?`)
        .bind(b.name, b.description ?? '', b.hypothesis ?? '', b.flagKey, b.ruleId, b.randomizationUnit, JSON.stringify(treatments), JSON.stringify(metrics), now(), x.id),
      auditStmt(c.env, actorOf(c as C), r!.p.id, r!.e.id, 'experiment', x.key, 'update', '', experimentJson(x), b),
    ]);
    const row = await c.env.DB.prepare('SELECT * FROM experiments WHERE id = ?').bind(x.id).first<any>();
    return c.json(experimentJson(row));
  });

  app.delete(`${base}/:x`, async (c) => {
    if (!allowed(c as C, 'writer')) return apiError(c as C, 403, 'Readers cannot delete experiments');
    const r = await envOr404(c as C);
    const x = r && await c.env.DB.prepare('SELECT * FROM experiments WHERE env_id = ? AND key = ?').bind(r.e.id, c.req.param('x')).first<any>();
    if (!x) return apiError(c as C, 404, 'Experiment not found');
    if (x.status === 'running') return apiError(c as C, 400, 'Stop the experiment before deleting it');
    await c.env.DB.batch([
      c.env.DB.prepare('DELETE FROM experiments WHERE id = ?').bind(x.id),
      auditStmt(c.env, actorOf(c as C), r!.p.id, r!.e.id, 'experiment', x.key, 'delete', '', experimentJson(x), null),
    ]);
    return c.body(null, 204);
  });

  // Start: the rule becomes an experiment rollout. Traffic not allocated to a treatment
  // gets the baseline and is not counted ("untracked").
  app.post(`${base}/:x/start`, async (c) => {
    if (!allowed(c as C, 'writer')) return apiError(c as C, 403, 'Readers cannot start experiments');
    const r = await envOr404(c as C);
    const x = r && await c.env.DB.prepare('SELECT * FROM experiments WHERE env_id = ? AND key = ?').bind(r.e.id, c.req.param('x')).first<any>();
    if (!x) return apiError(c as C, 404, 'Experiment not found');
    if (x.status === 'running') return apiError(c as C, 400, 'The experiment is already running');
    const other = await c.env.DB.prepare("SELECT key FROM experiments WHERE env_id = ? AND flag_key = ? AND status = 'running'").bind(r!.e.id, x.flag_key).first<any>();
    if (other) return apiError(c as C, 400, `Experiment ${other.key} is already running on this flag`);
    const fe = await flagEnv(c as C, r!.p.id, r!.e.id, x.flag_key);
    if (!fe) return apiError(c as C, 400, 'The flag no longer exists');
    const cfg = JSON.parse(fe.config);
    const previous = serveAt(cfg, x.rule_id);
    if (!previous) return apiError(c as C, 400, 'The rule this experiment runs on no longer exists');
    const treatments: any[] = JSON.parse(x.treatments);
    const used = treatments.reduce((s, t) => s + t.allocation, 0);
    const baseline = treatments.find((t) => t.baseline);
    const variations = treatments.map((t) => ({ variation: t.variation, weight: t.allocation }));
    if (used < 100000) variations.push({ variation: baseline.variation, weight: 100000 - used, untracked: true } as any);
    const rollout = { kind: 'experiment', seed: Math.floor(Math.random() * 2 ** 31), contextKind: x.context_kind, bucketBy: 'key', variations };
    const b = await body<{ comment?: string }>(c as C);
    let startCfg = setServe(cfg, x.rule_id, { rollout });
    if (x.holdout_key) {
      // Contexts in the holdout fail this prerequisite and get the flag's off variation, so they are never exposed.
      const h = await c.env.DB.prepare("SELECT flag_key FROM holdouts WHERE env_id = ? AND key = ? AND status = 'enabled'").bind(r!.e.id, x.holdout_key).first<any>();
      if (!h) return apiError(c as C, 400, 'The experiment\'s holdout has ended');
      startCfg = { ...startCfg, prerequisites: [...(startCfg.prerequisites ?? []).filter((q: any) => q.key !== h.flag_key), { key: h.flag_key, variation: 1 }] };
    }
    const res = await hubFor(c.env, r!.e.id).updateFlagEnv(r!.e.id, x.flag_key, startCfg, fe.version, actorOf(c as C),
      b?.comment || `Started experiment ${x.name}`, 'start-experiment');
    if (!res.ok) return apiError(c as C, (res as any).status, (res as any).error);
    const prev = previous.rollout ? { rollout: previous.rollout } : { variation: previous.variation };
    await c.env.DB.batch([
      c.env.DB.prepare("UPDATE experiments SET status = 'running', iteration = iteration + 1, previous_serve = ?, started_at = ?, stopped_at = NULL, winner_variation = NULL, updated_at = ? WHERE id = ?")
        .bind(JSON.stringify(prev), now(), now(), x.id),
      auditStmt(c.env, actorOf(c as C), r!.p.id, r!.e.id, 'experiment', x.key, 'start', b?.comment ?? '', undefined, undefined),
    ]);
    forgetRunning(r!.e.id);
    const row = await c.env.DB.prepare('SELECT * FROM experiments WHERE id = ?').bind(x.id).first<any>();
    return c.json(experimentJson(row));
  });

  // Stop: the rule goes back to what it served before, or serves the winner if one is given.
  app.post(`${base}/:x/stop`, async (c) => {
    if (!allowed(c as C, 'writer')) return apiError(c as C, 403, 'Readers cannot stop experiments');
    const r = await envOr404(c as C);
    const x = r && await c.env.DB.prepare('SELECT * FROM experiments WHERE env_id = ? AND key = ?').bind(r.e.id, c.req.param('x')).first<any>();
    if (!x) return apiError(c as C, 404, 'Experiment not found');
    if (x.status !== 'running') return apiError(c as C, 400, 'The experiment is not running');
    const b = (await body<{ winnerVariation?: number; comment?: string }>(c as C)) ?? {};
    const treatments: any[] = JSON.parse(x.treatments);
    if (b.winnerVariation !== undefined && !treatments.some((t) => t.variation === b.winnerVariation)) return apiError(c as C, 400, 'The winner must be one of the treatments');
    const fe = await flagEnv(c as C, r!.p.id, r!.e.id, x.flag_key);
    if (fe) {
      const cfg = JSON.parse(fe.config);
      if (serveAt(cfg, x.rule_id)) {
        const serve = b.winnerVariation !== undefined ? { variation: b.winnerVariation } : JSON.parse(x.previous_serve ?? '{"variation":0}');
        let stopCfg = setServe(cfg, x.rule_id, serve);
        if (x.holdout_key) stopCfg = { ...stopCfg, prerequisites: (stopCfg.prerequisites ?? []).filter((q: any) => !String(q.key).startsWith('holdout-')) };
        const res = await hubFor(c.env, r!.e.id).updateFlagEnv(r!.e.id, x.flag_key, stopCfg, null, actorOf(c as C),
          b.comment || (b.winnerVariation !== undefined ? `Shipped the winner of ${x.name}` : `Stopped experiment ${x.name}`), 'stop-experiment');
        if (!res.ok) return apiError(c as C, (res as any).status, (res as any).error);
      }
    }
    await c.env.DB.batch([
      c.env.DB.prepare("UPDATE experiments SET status = 'stopped', stopped_at = ?, winner_variation = ?, updated_at = ? WHERE id = ?")
        .bind(now(), b.winnerVariation ?? null, now(), x.id),
      auditStmt(c.env, actorOf(c as C), r!.p.id, r!.e.id, 'experiment', x.key, 'stop', b.comment ?? '', undefined, { winnerVariation: b.winnerVariation ?? null }),
    ]);
    forgetRunning(r!.e.id);
    const row = await c.env.DB.prepare('SELECT * FROM experiments WHERE id = ?').bind(x.id).first<any>();
    return c.json(experimentJson(row));
  });

  app.get(`${base}/:x/results`, async (c) => {
    const r = await envOr404(c as C);
    const x = r && await c.env.DB.prepare('SELECT * FROM experiments WHERE env_id = ? AND key = ?').bind(r.e.id, c.req.param('x')).first<any>();
    if (!x) return apiError(c as C, 404, 'Experiment not found');
    const metric = c.req.query('metric') ?? JSON.parse(x.metric_keys)[0];
    const iteration = Number(c.req.query('iteration') ?? x.iteration) || x.iteration;
    const res = await experimentResults(c.env, x, metric, iteration);
    return res ? c.json(res) : apiError(c as C, 404, 'Metric not found');
  });
}
