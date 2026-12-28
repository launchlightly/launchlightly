// REST API in LaunchDarkly's shapes for webhooks, audit log subscriptions (Slack, Microsoft
// Teams, Mattermost, Datadog), flag triggers and data export destinations.
import type { Hono } from 'hono';
import type { Env } from '../env';
import { newId, now, randomHex, sha256, timingSafeEqual } from '../crypto';
import { applyJsonPatch, Instruction } from '../semantic';
import { ValidationError } from '../compile';
import { hubFor } from '../sdk/stream';
import { flagRes, envRes, Statement } from '../api/policy';
import { ldMember } from '../api/ldshape';
import { actorOf, apiError, AppEnv, auditStmt, authorize, body, C, envByKey, projectByKey } from '../api/util';
import { auditRow, ldAuditEntry, sentenceOf } from './audit';
import { kickNotifier } from './notifier';
import { DESTINATION_KINDS, destinationJson, validateDestination } from './export';

const link = (href: string) => ({ href, type: 'application/json' });
const SUBSCRIPTION_KINDS: Record<string, string[]> = { slack: ['url'], msteams: ['url'], mattermost: ['url'], datadog: ['apiKey'] };
export const TRIGGER_INTEGRATIONS = ['generic-trigger', 'datadog', 'dynatrace', 'dynatrace-cloud-automation', 'honeycomb', 'new-relic-apm', 'new-relic-v2', 'signalfx'];

/** Statements as LaunchDarkly's webhooks take them; an empty list means every change. */
export function validateStatements(s: unknown): string | null {
  if (s === undefined || s === null) return null;
  if (!Array.isArray(s)) return 'statements must be a list';
  for (const st of s as any[]) {
    if (!st || (st.effect !== 'allow' && st.effect !== 'deny')) return 'Each statement needs effect allow or deny';
    if (!!st.actions === !!st.notActions) return 'Give either actions or notActions';
    if (!!st.resources === !!st.notResources) return 'Give either resources or notResources';
  }
  return null;
}
const cleanStatements = (s: any[] | null | undefined): Statement[] => (s ?? []).map((st) => {
  const out: any = { effect: st.effect };
  for (const k of ['resources', 'notResources', 'actions', 'notActions']) if (Array.isArray(st[k])) out[k] = st[k].map(String);
  return out;
});
const validUrl = (u: unknown) => { try { const x = new URL(String(u)); return x.protocol === 'https:' || x.protocol === 'http:'; } catch { return false; } };
const strList = (v: unknown) => (Array.isArray(v) ? v.map(String) : []);
const patchOps = (raw: any) => (Array.isArray(raw) ? raw : Array.isArray(raw?.patch) ? raw.patch : null);

// ---- webhooks ----

function webhookJson(w: any, showSecret: boolean) {
  const out: any = {
    _links: { self: link(`/api/v2/webhooks/${w.id}`) }, _id: w.id, name: w.name || undefined, url: w.url,
    statements: JSON.parse(w.statements), on: !!w.on_, tags: JSON.parse(w.tags), hasBearerToken: !!w.bearer_token,
  };
  if (w.secret) out.secret = showSecret ? w.secret : '********';
  if (!out.statements.length) delete out.statements;
  return out;
}

async function deliveriesJson(c: C, kind: string, id: string) {
  const rows = await c.env.DB.prepare('SELECT * FROM deliveries WHERE target_kind = ? AND target_id = ? ORDER BY id DESC LIMIT 50').bind(kind, id).all<any>();
  const out = [];
  for (const d of rows.results) {
    const r = await auditRow(c.env, d.audit_id);
    out.push({ _id: d.id, status: d.status, attempts: d.attempts, responseCode: d.response_code, error: d.error, createdAt: d.created_at,
      deliveredAt: d.delivered_at, nextAttemptAt: d.status === 'pending' ? d.next_at : null, auditLogEntryId: String(d.audit_id), title: r ? sentenceOf(r).title : '' });
  }
  return { items: out };
}

// ---- audit log subscriptions ----

function subscriptionJson(s: any, stats?: { ok: number; failed: number; lastOk: number | null; lastError: string | null }) {
  const out: any = {
    _links: { self: link(`/api/v2/integrations/${s.integration_key}/${s.id}`), parent: link(`/api/v2/integrations/${s.integration_key}`) },
    _id: s.id, kind: s.integration_key, name: s.name, config: JSON.parse(s.config), statements: JSON.parse(s.statements),
    on: !!s.on_, tags: JSON.parse(s.tags),
  };
  if (stats) out._status = { successCount: stats.ok, lastSuccess: stats.lastOk ?? undefined, errorCount: stats.failed, lastError: stats.lastError ?? undefined };
  return out;
}

function validateSubscription(key: string, cfg: any): string | null {
  const need = SUBSCRIPTION_KINDS[key];
  if (!need) return `LaunchLightly can send audit log events to ${Object.keys(SUBSCRIPTION_KINDS).join(', ')}`;
  if (!cfg || typeof cfg !== 'object') return 'config is required';
  for (const k of need) if (!cfg[k]) return `config.${k} is required`;
  if (cfg.url !== undefined && !validUrl(cfg.url)) return 'config.url must be an http or https URL';
  if (cfg.hostURL !== undefined && cfg.hostURL !== '' && !validUrl(cfg.hostURL)) return 'config.hostURL must be a URL';
  return null;
}

async function subscriptionStats(c: C, id: string) {
  const r = await c.env.DB.prepare(`SELECT SUM(status = 'ok') AS ok, SUM(status = 'failed') AS failed, MAX(delivered_at) AS last_ok,
    (SELECT error FROM deliveries WHERE target_kind = 'subscription' AND target_id = ?1 AND status = 'failed' ORDER BY id DESC LIMIT 1) AS last_error
    FROM deliveries WHERE target_kind = 'subscription' AND target_id = ?1`).bind(id).first<any>();
  return { ok: r?.ok ?? 0, failed: r?.failed ?? 0, lastOk: r?.last_ok ?? null, lastError: r?.last_error ?? null };
}

// ---- flag triggers ----

async function triggerJson(c: C, t: any, p: any, e: any, url?: string) {
  const m = t.maintainer_id ? await c.env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(t.maintainer_id).first<any>() : null;
  const self = `/api/v2/flags/${p.key}/${t.flag_key}/triggers/${e.key}/${t.id}`;
  return {
    _id: t.id, _version: t.version, _creationDate: t.created_at, _maintainerId: t.maintainer_id ?? undefined,
    _maintainer: m ? (({ _id, email, firstName, lastName, role }) => ({ _id, email, firstName, lastName, role, _links: {} }))(ldMember(m) as any) : undefined,
    enabled: !!t.enabled, _status: t.enabled ? 'enabled' : 'disabled', _integrationKey: t.integration_key, instructions: JSON.parse(t.instructions),
    _lastTriggeredAt: t.last_triggered_at ?? undefined, _recentTriggerBodies: JSON.parse(t.recent_bodies), _triggerCount: t.trigger_count,
    triggerURL: url, _links: { self: link(self), parent: link(`/api/v2/flags/${p.key}/${t.flag_key}/triggers/${e.key}`) },
  };
}

function validTriggerActions(ins: any): string | null {
  if (!Array.isArray(ins) || ins.length !== 1 || !['turnFlagOn', 'turnFlagOff'].includes(ins[0]?.kind)) return 'A trigger takes one instruction: turnFlagOn or turnFlagOff';
  return null;
}

const origin = (c: C) => new URL(c.req.url).origin;

async function newTriggerSecret(): Promise<{ secret: string; hash: string }> {
  const secret = randomHex(24);
  return { secret, hash: await sha256(secret) };
}

export function registerIntegrationRoutes(app: Hono<AppEnv>) {
  // LaunchDarkly's single audit log entry, the shape webhooks deliver.
  app.get('/api/v2/auditlog/:id', async (c) => {
    const id = Number(c.req.param('id'));
    const r = Number.isInteger(id) ? await auditRow(c.env, id) : null;
    return r ? c.json(ldAuditEntry(r, origin(c as C))) : apiError(c as C, 404, 'Audit log entry not found');
  });

  // ---- webhooks ----
  const wres = (id: string) => [{ type: 'webhook', key: id }];
  app.get('/api/v2/webhooks', async (c) => {
    if (!authorize(c as C, 'admin', ['viewWebhooks'], wres('*'))) return apiError(c as C, 403, 'Only admins can see webhooks');
    const rows = await c.env.DB.prepare('SELECT * FROM webhooks ORDER BY created_at').all<any>();
    return c.json({ _links: { self: link('/api/v2/webhooks') }, items: rows.results.map((w) => webhookJson(w, true)), totalCount: rows.results.length });
  });
  app.get('/api/v2/webhooks/:id', async (c) => {
    if (!authorize(c as C, 'admin', ['viewWebhooks'], wres(c.req.param('id')))) return apiError(c as C, 403, 'Only admins can see webhooks');
    const w = await c.env.DB.prepare('SELECT * FROM webhooks WHERE id = ?').bind(c.req.param('id')).first<any>();
    return w ? c.json(webhookJson(w, true)) : apiError(c as C, 404, 'Webhook not found');
  });
  app.get('/api/v2/webhooks/:id/deliveries', async (c) => {
    if (!authorize(c as C, 'admin', ['viewWebhooks'], wres(c.req.param('id')))) return apiError(c as C, 403, 'Only admins can see webhooks');
    return c.json(await deliveriesJson(c as C, 'webhook', c.req.param('id')));
  });
  app.post('/api/v2/webhooks', async (c) => {
    const b = await body<any>(c as C);
    if (!b || !validUrl(b.url)) return apiError(c as C, 400, 'url must be an http or https URL');
    const err = validateStatements(b.statements);
    if (err) return apiError(c as C, 400, err);
    const id = newId();
    if (!authorize(c as C, 'admin', ['createWebhook'], wres(id))) return apiError(c as C, 403, 'Only admins can add webhooks');
    const secret = b.secret ? String(b.secret) : b.sign ? randomHex(20) : null;
    const row = { id, name: String(b.name ?? ''), url: String(b.url), secret, bearer_token: b.bearerToken ? String(b.bearerToken) : null,
      statements: JSON.stringify(cleanStatements(b.statements)), on_: b.on === false ? 0 : 1, tags: JSON.stringify(strList(b.tags)), created_at: now() };
    await c.env.DB.batch([
      c.env.DB.prepare('INSERT INTO webhooks (id, name, url, secret, bearer_token, statements, on_, tags, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .bind(row.id, row.name, row.url, row.secret, row.bearer_token, row.statements, row.on_, row.tags, row.created_at),
      auditStmt(c.env, actorOf(c as C), null, null, 'webhook', id, 'create', '', undefined, webhookJson(row, false)),
    ]);
    return c.json(webhookJson(row, true), 201);
  });
  app.patch('/api/v2/webhooks/:id', async (c) => {
    const w = await c.env.DB.prepare('SELECT * FROM webhooks WHERE id = ?').bind(c.req.param('id')).first<any>();
    if (!w) return apiError(c as C, 404, 'Webhook not found');
    if (!authorize(c as C, 'admin', ['updateUrl', 'updateStatements', 'updateOn'], wres(w.id))) return apiError(c as C, 403, 'Only admins can change webhooks');
    const ops = patchOps(await body<any>(c as C));
    if (!ops) return apiError(c as C, 400, 'Send a JSON Patch: a list of operations');
    const doc: any = { name: w.name, url: w.url, secret: w.secret ?? '', bearerToken: w.bearer_token ?? '', statements: JSON.parse(w.statements), on: !!w.on_, tags: JSON.parse(w.tags) };
    let next: any;
    try { next = applyJsonPatch(doc, ops); } catch (e) { return apiError(c as C, 400, e instanceof ValidationError ? e.message : 'Bad patch'); }
    if (!validUrl(next.url)) return apiError(c as C, 400, 'url must be an http or https URL');
    const err = validateStatements(next.statements ?? []);
    if (err) return apiError(c as C, 400, err);
    const row = { ...w, name: String(next.name ?? ''), url: String(next.url), secret: next.secret ? String(next.secret) : null,
      bearer_token: next.bearerToken ? String(next.bearerToken) : null, statements: JSON.stringify(cleanStatements(next.statements)),
      on_: next.on === false ? 0 : 1, tags: JSON.stringify(strList(next.tags)) };
    await c.env.DB.batch([
      c.env.DB.prepare('UPDATE webhooks SET name = ?, url = ?, secret = ?, bearer_token = ?, statements = ?, on_ = ?, tags = ? WHERE id = ?')
        .bind(row.name, row.url, row.secret, row.bearer_token, row.statements, row.on_, row.tags, w.id),
      auditStmt(c.env, actorOf(c as C), null, null, 'webhook', w.id, 'update', '', webhookJson(w, false), webhookJson(row, false)),
    ]);
    return c.json(webhookJson(row, true));
  });
  app.delete('/api/v2/webhooks/:id', async (c) => {
    const w = await c.env.DB.prepare('SELECT * FROM webhooks WHERE id = ?').bind(c.req.param('id')).first<any>();
    if (!w) return apiError(c as C, 404, 'Webhook not found');
    if (!authorize(c as C, 'admin', ['deleteWebhook'], wres(w.id))) return apiError(c as C, 403, 'Only admins can delete webhooks');
    await c.env.DB.batch([
      c.env.DB.prepare('DELETE FROM webhooks WHERE id = ?').bind(w.id),
      c.env.DB.prepare("DELETE FROM deliveries WHERE target_kind = 'webhook' AND target_id = ?").bind(w.id),
      auditStmt(c.env, actorOf(c as C), null, null, 'webhook', w.id, 'delete', '', webhookJson(w, false), null),
    ]);
    return c.body(null, 204);
  });

  // ---- audit log subscriptions ----
  const ires = (key: string, id: string) => [{ type: 'integration', key: id }, { type: key, key: '*' }].slice(0, 1);
  app.get('/api/v2/integrations/:key', async (c) => {
    if (!authorize(c as C, 'admin', ['viewIntegration'], ires(c.req.param('key'), '*'))) return apiError(c as C, 403, 'Only admins can see integrations');
    const rows = await c.env.DB.prepare('SELECT * FROM audit_subscriptions WHERE integration_key = ? ORDER BY created_at').bind(c.req.param('key')).all<any>();
    const items = [];
    for (const s of rows.results) items.push(subscriptionJson(s, await subscriptionStats(c as C, s.id)));
    return c.json({ _links: { self: link(`/api/v2/integrations/${c.req.param('key')}`) }, items });
  });
  app.get('/api/v2/integrations/:key/:id', async (c) => {
    if (!authorize(c as C, 'admin', ['viewIntegration'], ires(c.req.param('key'), c.req.param('id')))) return apiError(c as C, 403, 'Only admins can see integrations');
    const s = await c.env.DB.prepare('SELECT * FROM audit_subscriptions WHERE integration_key = ? AND id = ?').bind(c.req.param('key'), c.req.param('id')).first<any>();
    return s ? c.json(subscriptionJson(s, await subscriptionStats(c as C, s.id))) : apiError(c as C, 404, 'Integration not found');
  });
  app.get('/api/v2/integrations/:key/:id/deliveries', async (c) => {
    if (!authorize(c as C, 'admin', ['viewIntegration'], ires(c.req.param('key'), c.req.param('id')))) return apiError(c as C, 403, 'Only admins can see integrations');
    return c.json(await deliveriesJson(c as C, 'subscription', c.req.param('id')));
  });
  app.post('/api/v2/integrations/:key', async (c) => {
    const key = c.req.param('key');
    const b = await body<any>(c as C);
    if (!b?.name) return apiError(c as C, 400, 'name is required');
    const err = validateSubscription(key, b.config) ?? validateStatements(b.statements);
    if (err) return apiError(c as C, 400, err);
    const id = newId();
    if (!authorize(c as C, 'admin', ['createIntegration'], ires(key, id))) return apiError(c as C, 403, 'Only admins can add integrations');
    const row = { id, integration_key: key, name: String(b.name), config: JSON.stringify(b.config), statements: JSON.stringify(cleanStatements(b.statements)),
      on_: b.on === false ? 0 : 1, tags: JSON.stringify(strList(b.tags)), created_at: now() };
    await c.env.DB.batch([
      c.env.DB.prepare('INSERT INTO audit_subscriptions (id, integration_key, name, config, statements, on_, tags, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .bind(row.id, row.integration_key, row.name, row.config, row.statements, row.on_, row.tags, row.created_at),
      auditStmt(c.env, actorOf(c as C), null, null, 'integration', id, 'create', '', undefined, { kind: key, name: row.name }),
    ]);
    return c.json(subscriptionJson(row), 201);
  });
  app.patch('/api/v2/integrations/:key/:id', async (c) => {
    const s = await c.env.DB.prepare('SELECT * FROM audit_subscriptions WHERE integration_key = ? AND id = ?').bind(c.req.param('key'), c.req.param('id')).first<any>();
    if (!s) return apiError(c as C, 404, 'Integration not found');
    if (!authorize(c as C, 'admin', ['updateConfiguration', 'updateOn'], ires(s.integration_key, s.id))) return apiError(c as C, 403, 'Only admins can change integrations');
    const ops = patchOps(await body<any>(c as C));
    if (!ops) return apiError(c as C, 400, 'Send a JSON Patch: a list of operations');
    const doc: any = { name: s.name, config: JSON.parse(s.config), statements: JSON.parse(s.statements), on: !!s.on_, tags: JSON.parse(s.tags) };
    let next: any;
    try { next = applyJsonPatch(doc, ops); } catch (e) { return apiError(c as C, 400, e instanceof ValidationError ? e.message : 'Bad patch'); }
    const err = validateSubscription(s.integration_key, next.config) ?? validateStatements(next.statements ?? []);
    if (err) return apiError(c as C, 400, err);
    const row = { ...s, name: String(next.name ?? s.name), config: JSON.stringify(next.config), statements: JSON.stringify(cleanStatements(next.statements)),
      on_: next.on === false ? 0 : 1, tags: JSON.stringify(strList(next.tags)) };
    await c.env.DB.batch([
      c.env.DB.prepare('UPDATE audit_subscriptions SET name = ?, config = ?, statements = ?, on_ = ?, tags = ? WHERE id = ?')
        .bind(row.name, row.config, row.statements, row.on_, row.tags, s.id),
      auditStmt(c.env, actorOf(c as C), null, null, 'integration', s.id, 'update', '', { name: s.name, on: !!s.on_ }, { name: row.name, on: !!row.on_ }),
    ]);
    return c.json(subscriptionJson(row, await subscriptionStats(c as C, s.id)));
  });
  app.delete('/api/v2/integrations/:key/:id', async (c) => {
    const s = await c.env.DB.prepare('SELECT * FROM audit_subscriptions WHERE integration_key = ? AND id = ?').bind(c.req.param('key'), c.req.param('id')).first<any>();
    if (!s) return apiError(c as C, 404, 'Integration not found');
    if (!authorize(c as C, 'admin', ['deleteIntegration'], ires(s.integration_key, s.id))) return apiError(c as C, 403, 'Only admins can delete integrations');
    await c.env.DB.batch([
      c.env.DB.prepare('DELETE FROM audit_subscriptions WHERE id = ?').bind(s.id),
      c.env.DB.prepare("DELETE FROM deliveries WHERE target_kind = 'subscription' AND target_id = ?").bind(s.id),
      auditStmt(c.env, actorOf(c as C), null, null, 'integration', s.id, 'delete', '', { kind: s.integration_key, name: s.name }, null),
    ]);
    return c.body(null, 204);
  });

  // ---- flag triggers ----
  async function triggerScope(c: C) {
    const p = await projectByKey(c.env, c.req.param('p') ?? '');
    if (!p) return null;
    const e = await envByKey(c.env, p.id, c.req.param('e') ?? '');
    const f = await c.env.DB.prepare('SELECT * FROM flags WHERE project_id = ? AND key = ?').bind(p.id, c.req.param('f')).first<any>();
    return e && f ? { p, e, f } : null;
  }
  const tbase = '/api/v2/flags/:p/:f/triggers/:e';
  app.get(tbase, async (c) => {
    const r = await triggerScope(c as C);
    if (!r) return apiError(c as C, 404, 'Flag or environment not found');
    const rows = await c.env.DB.prepare('SELECT * FROM flag_triggers WHERE project_id = ? AND env_id = ? AND flag_key = ? ORDER BY created_at').bind(r.p.id, r.e.id, r.f.key).all<any>();
    const items = [];
    for (const t of rows.results) items.push(await triggerJson(c as C, t, r.p, r.e));
    return c.json({ items, totalCount: items.length, _links: { self: link(`/api/v2/flags/${r.p.key}/${r.f.key}/triggers/${r.e.key}`) } });
  });
  app.get(`${tbase}/:id`, async (c) => {
    const r = await triggerScope(c as C);
    const t = r && await c.env.DB.prepare('SELECT * FROM flag_triggers WHERE id = ? AND env_id = ? AND flag_key = ?').bind(c.req.param('id'), r.e.id, r.f.key).first<any>();
    return t ? c.json(await triggerJson(c as C, t, r!.p, r!.e)) : apiError(c as C, 404, 'Trigger not found');
  });
  app.post(tbase, async (c) => {
    const r = await triggerScope(c as C);
    if (!r) return apiError(c as C, 404, 'Flag or environment not found');
    if (!authorize(c as C, 'writer', ['createTriggers'], flagRes(r.p, r.e, r.f))) return apiError(c as C, 403, 'You cannot add triggers to this flag here');
    const b = await body<any>(c as C);
    if (!TRIGGER_INTEGRATIONS.includes(b?.integrationKey)) return apiError(c as C, 400, `integrationKey must be one of ${TRIGGER_INTEGRATIONS.join(', ')}`);
    const err = validTriggerActions(b.instructions);
    if (err) return apiError(c as C, 400, err);
    const { secret, hash } = await newTriggerSecret();
    const t = { id: newId(), project_id: r.p.id, env_id: r.e.id, flag_key: r.f.key, integration_key: b.integrationKey, instructions: JSON.stringify(b.instructions.map((i: any) => ({ kind: i.kind }))),
      enabled: 1, secret_hash: hash, version: 1, maintainer_id: (c as C).get('user').id ?? null,
      trigger_count: 0, last_triggered_at: null, recent_bodies: '[]', created_at: now() };
    await c.env.DB.batch([
      c.env.DB.prepare(`INSERT INTO flag_triggers (id, project_id, env_id, flag_key, integration_key, instructions, enabled, secret_hash, version, maintainer_id, created_at)
        VALUES (?, ?, ?, ?, ?, ?, 1, ?, 1, ?, ?)`).bind(t.id, t.project_id, t.env_id, t.flag_key, t.integration_key, t.instructions, t.secret_hash, t.maintainer_id, t.created_at),
      auditStmt(c.env, actorOf(c as C), r.p.id, r.e.id, 'trigger', r.f.key, 'create', b.comment ?? '', undefined, { id: t.id, integrationKey: t.integration_key, instructions: b.instructions }),
    ]);
    return c.json(await triggerJson(c as C, t, r.p, r.e, `${origin(c as C)}/webhook/triggers/${t.id}/${secret}`), 201);
  });
  app.patch(`${tbase}/:id`, async (c) => {
    const r = await triggerScope(c as C);
    const t = r && await c.env.DB.prepare('SELECT * FROM flag_triggers WHERE id = ? AND env_id = ? AND flag_key = ?').bind(c.req.param('id'), r.e.id, r.f.key).first<any>();
    if (!r || !t) return apiError(c as C, 404, 'Trigger not found');
    if (!authorize(c as C, 'writer', ['updateTriggers'], flagRes(r.p, r.e, r.f))) return apiError(c as C, 403, 'You cannot change triggers on this flag here');
    const b = await body<any>(c as C);
    if (!Array.isArray(b?.instructions) || !b.instructions.length) return apiError(c as C, 400, 'Send instructions such as enableTrigger, disableTrigger, cycleTriggerUrl or replaceTriggerActionInstructions');
    const next = { ...t };
    let url: string | undefined;
    for (const i of b.instructions) {
      if (i.kind === 'enableTrigger') next.enabled = 1;
      else if (i.kind === 'disableTrigger') next.enabled = 0;
      else if (i.kind === 'cycleTriggerUrl') { const s = await newTriggerSecret(); next.secret_hash = s.hash; url = `${origin(c as C)}/webhook/triggers/${t.id}/${s.secret}`; }
      else if (i.kind === 'replaceTriggerActionInstructions') {
        const err = validTriggerActions(i.value);
        if (err) return apiError(c as C, 400, err);
        next.instructions = JSON.stringify(i.value.map((x: any) => ({ kind: x.kind })));
      } else return apiError(c as C, 400, `Unknown instruction ${i.kind}`);
    }
    next.version = t.version + 1;
    await c.env.DB.batch([
      c.env.DB.prepare('UPDATE flag_triggers SET enabled = ?, secret_hash = ?, instructions = ?, version = ? WHERE id = ?').bind(next.enabled, next.secret_hash, next.instructions, next.version, t.id),
      auditStmt(c.env, actorOf(c as C), r.p.id, r.e.id, 'trigger', r.f.key, 'update', b.comment ?? '', { id: t.id, enabled: !!t.enabled, instructions: JSON.parse(t.instructions) },
        { id: t.id, enabled: !!next.enabled, instructions: JSON.parse(next.instructions), urlCycled: !!url }),
    ]);
    return c.json(await triggerJson(c as C, next, r.p, r.e, url));
  });
  app.delete(`${tbase}/:id`, async (c) => {
    const r = await triggerScope(c as C);
    const t = r && await c.env.DB.prepare('SELECT * FROM flag_triggers WHERE id = ? AND env_id = ? AND flag_key = ?').bind(c.req.param('id'), r.e.id, r.f.key).first<any>();
    if (!r || !t) return apiError(c as C, 404, 'Trigger not found');
    if (!authorize(c as C, 'writer', ['deleteTriggers'], flagRes(r.p, r.e, r.f))) return apiError(c as C, 403, 'You cannot delete triggers on this flag here');
    await c.env.DB.batch([
      c.env.DB.prepare('DELETE FROM flag_triggers WHERE id = ?').bind(t.id),
      auditStmt(c.env, actorOf(c as C), r.p.id, r.e.id, 'trigger', r.f.key, 'delete', '', { id: t.id }, null),
    ]);
    return c.body(null, 204);
  });

  // ---- data export destinations ----
  async function destScope(c: C) {
    const p = await projectByKey(c.env, c.req.param('p') ?? '');
    const e = p && await envByKey(c.env, p.id, c.req.param('e') ?? '');
    return p && e ? { p, e } : null;
  }
  const dres = (p: any, e: any, id: string) => [...envRes(p, e), { type: 'destination', key: id }];
  app.get('/api/v2/destinations', async (c) => {
    if (!authorize(c as C, 'admin', ['viewDestination'], [{ type: 'proj', key: '*' }, { type: 'env', key: '*' }, { type: 'destination', key: '*' }])) return apiError(c as C, 403, 'Only admins can see destinations');
    const rows = await c.env.DB.prepare(`SELECT d.*, p.key AS project_key, e.key AS env_key FROM destinations d JOIN projects p ON p.id = d.project_id
      JOIN environments e ON e.id = d.env_id ORDER BY d.created_at`).all<any>();
    return c.json({ _links: { self: link('/api/v2/destinations') }, items: rows.results.map((d) => destinationJson(d, d.project_key, d.env_key)) });
  });
  app.get('/api/v2/destinations/:p/:e', async (c) => {
    const r = await destScope(c as C);
    if (!r) return apiError(c as C, 404, 'Project or environment not found');
    if (!authorize(c as C, 'admin', ['viewDestination'], dres(r.p, r.e, '*'))) return apiError(c as C, 403, 'Only admins can see destinations');
    const rows = await c.env.DB.prepare('SELECT * FROM destinations WHERE env_id = ? ORDER BY created_at').bind(r.e.id).all<any>();
    return c.json({ _links: { self: link(`/api/v2/destinations/${r.p.key}/${r.e.key}`) }, items: rows.results.map((d) => destinationJson(d, r.p.key, r.e.key)) });
  });
  app.get('/api/v2/destinations/:p/:e/:id', async (c) => {
    const r = await destScope(c as C);
    const d = r && await c.env.DB.prepare('SELECT * FROM destinations WHERE id = ? AND env_id = ?').bind(c.req.param('id'), r.e.id).first<any>();
    if (!r || !d) return apiError(c as C, 404, 'Destination not found');
    if (!authorize(c as C, 'admin', ['viewDestination'], dres(r.p, r.e, d.id))) return apiError(c as C, 403, 'Only admins can see destinations');
    return c.json(destinationJson(d, r.p.key, r.e.key));
  });
  app.post('/api/v2/destinations/:p/:e', async (c) => {
    const r = await destScope(c as C);
    if (!r) return apiError(c as C, 404, 'Project or environment not found');
    const b = await body<any>(c as C);
    const err = validateDestination(b?.kind, b?.config);
    if (err) return apiError(c as C, 400, err);
    const id = newId();
    if (!authorize(c as C, 'admin', ['createDestination'], dres(r.p, r.e, id))) return apiError(c as C, 403, 'Only admins can add destinations');
    const d = { id, project_id: r.p.id, env_id: r.e.id, name: String(b.name ?? ''), kind: b.kind, config: JSON.stringify(b.config), on_: b.on === false ? 0 : 1,
      version: 1, maintainer_id: (c as C).get('user').id, sent_count: 0, created_at: now() };
    await c.env.DB.batch([
      c.env.DB.prepare('INSERT INTO destinations (id, project_id, env_id, name, kind, config, on_, version, maintainer_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)')
        .bind(d.id, d.project_id, d.env_id, d.name, d.kind, d.config, d.on_, d.maintainer_id, d.created_at),
      auditStmt(c.env, actorOf(c as C), r.p.id, r.e.id, 'destination', id, 'create', '', undefined, { kind: d.kind, name: d.name, on: !!d.on_ }),
    ]);
    destinationsChanged(r.e.id);
    return c.json(destinationJson(d, r.p.key, r.e.key), 201);
  });
  app.patch('/api/v2/destinations/:p/:e/:id', async (c) => {
    const r = await destScope(c as C);
    const d = r && await c.env.DB.prepare('SELECT * FROM destinations WHERE id = ? AND env_id = ?').bind(c.req.param('id'), r.e.id).first<any>();
    if (!r || !d) return apiError(c as C, 404, 'Destination not found');
    if (!authorize(c as C, 'admin', ['updateConfiguration', 'updateOn', 'updateName'], dres(r.p, r.e, d.id))) return apiError(c as C, 403, 'Only admins can change destinations');
    const ops = patchOps(await body<any>(c as C));
    if (!ops) return apiError(c as C, 400, 'Send a JSON Patch: a list of operations');
    const cfg = JSON.parse(d.config);
    let next: any;
    try { next = applyJsonPatch({ name: d.name, config: cfg, on: !!d.on_ }, ops); } catch (e) { return apiError(c as C, 400, e instanceof ValidationError ? e.message : 'Bad patch'); }
    // A secret sent back obfuscated (as Terraform does after reading it) keeps the stored value.
    for (const k of Object.keys(next.config ?? {})) if (typeof next.config[k] === 'string' && next.config[k].startsWith('****') && cfg[k]) next.config[k] = cfg[k];
    const err = validateDestination(d.kind, next.config);
    if (err) return apiError(c as C, 400, err);
    const row = { ...d, name: String(next.name ?? ''), config: JSON.stringify(next.config), on_: next.on === false ? 0 : 1, version: d.version + 1 };
    await c.env.DB.batch([
      c.env.DB.prepare('UPDATE destinations SET name = ?, config = ?, on_ = ?, version = ? WHERE id = ?').bind(row.name, row.config, row.on_, row.version, d.id),
      auditStmt(c.env, actorOf(c as C), r.p.id, r.e.id, 'destination', d.id, 'update', '', { name: d.name, on: !!d.on_ }, { name: row.name, on: !!row.on_ }),
    ]);
    destinationsChanged(r.e.id);
    return c.json(destinationJson(row, r.p.key, r.e.key));
  });
  app.delete('/api/v2/destinations/:p/:e/:id', async (c) => {
    const r = await destScope(c as C);
    const d = r && await c.env.DB.prepare('SELECT * FROM destinations WHERE id = ? AND env_id = ?').bind(c.req.param('id'), r.e.id).first<any>();
    if (!r || !d) return apiError(c as C, 404, 'Destination not found');
    if (!authorize(c as C, 'admin', ['deleteDestination'], dres(r.p, r.e, d.id))) return apiError(c as C, 403, 'Only admins can delete destinations');
    await c.env.DB.batch([
      c.env.DB.prepare('DELETE FROM destinations WHERE id = ?').bind(d.id),
      auditStmt(c.env, actorOf(c as C), r.p.id, r.e.id, 'destination', d.id, 'delete', '', { kind: d.kind, name: d.name }, null),
    ]);
    destinationsChanged(r.e.id);
    return c.body(null, 204);
  });
}

// The export path caches each environment's destinations for a short while.
import { forgetDestinations } from './export';
const destinationsChanged = (envId: string) => forgetDestinations(envId);

/** The secret URL that external tools call to fire a trigger. */
export function registerTriggerEndpoint(app: Hono<{ Bindings: Env }>) {
  app.post('/webhook/triggers/:id/:secret', async (c) => {
    const t = await c.env.DB.prepare('SELECT * FROM flag_triggers WHERE id = ?').bind(c.req.param('id')).first<any>();
    if (!t || !timingSafeEqual(t.secret_hash, await sha256(c.req.param('secret')))) return c.json({ code: 'not_found', message: 'No such trigger' }, 404);
    if (!t.enabled) return c.json({ code: 'trigger_disabled', message: 'This trigger is turned off' }, 403);
    const text = (await c.req.text().catch(() => '')).slice(0, 4096);
    let payload: unknown = text;
    try { payload = text ? JSON.parse(text) : {}; } catch { /* keep the text */ }
    const instructions = JSON.parse(t.instructions) as Instruction[];
    const res = await hubFor(c.env, t.env_id).applyInstructions(t.env_id, t.flag_key, instructions, null,
      { id: null, name: `Flag trigger (${t.integration_key})` }, `Triggered by ${t.integration_key}`);
    if (!res.ok) return c.json({ code: 'trigger_failed', message: res.error }, res.status as any);
    const at = Date.now();
    const recent = [{ timestamp: at, payload }, ...JSON.parse(t.recent_bodies)].slice(0, 10);
    await c.env.DB.prepare('UPDATE flag_triggers SET trigger_count = trigger_count + 1, last_triggered_at = ?, recent_bodies = ? WHERE id = ?')
      .bind(at, JSON.stringify(recent), t.id).run();
    kickNotifier(c.env, (p) => c.executionCtx.waitUntil(p), new URL(c.req.url).origin);
    return c.json({ status: 'ok', instructions });
  });
}

export { DESTINATION_KINDS };
