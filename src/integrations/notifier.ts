// One Notifier Durable Object for the whole deployment. After any change it reads new audit
// log entries, queues a delivery for every webhook and audit log subscription whose policy
// wants the change, and sends them, retrying failures with backoff from its alarm.
import { DurableObject } from 'cloudflare:workers';
import type { Env } from '../env';
import { hmac } from '../crypto';
import type { Statement } from '../api/policy';
import { AUDIT_SELECT, AuditRow, ldAuditEntry, sentenceOf, wanted } from './audit';

const RETRY_AFTER_MS = [5_000, 60_000, 5 * 60_000, 30 * 60_000, 2 * 3600_000];
const MAX_ATTEMPTS = RETRY_AFTER_MS.length + 1;
const KEEP_PER_TARGET = 100;

export function notifierFor(env: Env) {
  return env.NOTIFIER.get(env.NOTIFIER.idFromName('global'));
}

/** Tells the Notifier to look for new audit entries. Never throws. */
export function kickNotifier(env: Env, waitUntil?: (p: Promise<unknown>) => void, origin?: string) {
  if (!env.NOTIFIER) return;
  const p = notifierFor(env).kick(origin).catch((e) => console.error('notifier kick failed', e));
  if (waitUntil) waitUntil(p);
}

interface Target { kind: 'webhook' | 'subscription'; row: any; statements: Statement[] }

export class Notifier extends DurableObject<Env> {
  private running: Promise<void> | null = null;
  private again = false;

  /** Reads new audit entries and sends what is due. Calls that arrive while a run is going join the next run. */
  async kick(origin?: string): Promise<void> {
    if (origin) await this.ctx.storage.put('origin', origin);
    if (this.running) { this.again = true; return this.running; }
    this.running = (async () => {
      do { this.again = false; await this.scan(); await this.deliverDue(); } while (this.again);
    })().finally(() => { this.running = null; });
    return this.running;
  }

  async alarm(): Promise<void> {
    await this.kick();
  }

  private async scan(): Promise<void> {
    const db = this.env.DB;
    const cursor = (await db.prepare("SELECT v FROM notifier_state WHERE k = 'cursor'").first<{ v: number }>())?.v ?? 0;
    const [hooks, subs] = await db.batch([
      db.prepare('SELECT * FROM webhooks WHERE on_ = 1'),
      db.prepare('SELECT * FROM audit_subscriptions WHERE on_ = 1'),
    ]);
    const targets: Target[] = [
      ...(hooks.results as any[]).map((row) => ({ kind: 'webhook' as const, row, statements: JSON.parse(row.statements) })),
      ...(subs.results as any[]).map((row) => ({ kind: 'subscription' as const, row, statements: JSON.parse(row.statements) })),
    ];
    const rows = await db.prepare(`${AUDIT_SELECT} WHERE a.id > ? ORDER BY a.id LIMIT 500`).bind(cursor).all<AuditRow>();
    if (!rows.results.length) return;
    const now = Date.now();
    const stmts: D1PreparedStatement[] = [];
    for (const r of rows.results) {
      for (const t of targets) {
        if (!wanted(t.statements, r)) continue;
        stmts.push(db.prepare('INSERT INTO deliveries (target_kind, target_id, audit_id, next_at, created_at) VALUES (?, ?, ?, ?, ?)')
          .bind(t.kind, t.row.id, r.id, now, now));
      }
    }
    const last = rows.results[rows.results.length - 1].id;
    stmts.push(db.prepare("UPDATE notifier_state SET v = ? WHERE k = 'cursor' AND v < ?").bind(last, last));
    for (let i = 0; i < stmts.length; i += 100) await db.batch(stmts.slice(i, i + 100));
    if (rows.results.length === 500) this.again = true;
  }

  private async deliverDue(): Promise<void> {
    const db = this.env.DB;
    const now = Date.now();
    const due = await db.prepare(`SELECT d.*, a.id AS a_id FROM deliveries d JOIN audit_log a ON a.id = d.audit_id
      WHERE d.status = 'pending' AND d.next_at <= ? ORDER BY d.id LIMIT 50`).bind(now).all<any>();
    const origin = (await this.ctx.storage.get<string>('origin')) ?? '';
    const touched = new Set<string>();
    await Promise.all(due.results.map(async (d) => {
      touched.add(`${d.target_kind}:${d.target_id}`);
      let code: number | null = null;
      let error: string | null = null;
      try {
        const target = d.target_kind === 'webhook'
          ? await db.prepare('SELECT * FROM webhooks WHERE id = ?').bind(d.target_id).first<any>()
          : await db.prepare('SELECT * FROM audit_subscriptions WHERE id = ?').bind(d.target_id).first<any>();
        const row = await db.prepare(`${AUDIT_SELECT} WHERE a.id = ?`).bind(d.audit_id).first<AuditRow>();
        if (!target || !row) { await db.prepare("UPDATE deliveries SET status = 'failed', error = ? WHERE id = ?").bind('Target or entry no longer exists', d.id).run(); return; }
        const req = d.target_kind === 'webhook' ? await webhookRequest(target, row, origin) : subscriptionRequest(target, row, origin);
        const res = await fetch(req.url, { method: 'POST', headers: req.headers, body: req.body, signal: AbortSignal.timeout(10_000) });
        code = res.status;
        if (!res.ok) error = (await res.text().catch(() => '')).slice(0, 300) || `HTTP ${res.status}`;
        else await res.body?.cancel();
      } catch (e: any) { error = String(e?.message ?? e).slice(0, 300); }
      const attempts = d.attempts + 1;
      if (!error) {
        await db.prepare("UPDATE deliveries SET status = 'ok', attempts = ?, response_code = ?, error = NULL, delivered_at = ? WHERE id = ?").bind(attempts, code, Date.now(), d.id).run();
      } else {
        const done = attempts >= MAX_ATTEMPTS || (code !== null && code >= 400 && code < 500 && code !== 408 && code !== 429);
        await db.prepare('UPDATE deliveries SET status = ?, attempts = ?, response_code = ?, error = ?, next_at = ? WHERE id = ?')
          .bind(done ? 'failed' : 'pending', attempts, code, error, Date.now() + (RETRY_AFTER_MS[attempts - 1] ?? 0), d.id).run();
      }
    }));
    // Keep the newest deliveries per target.
    for (const key of touched) {
      const [kind, id] = key.split(':');
      await db.prepare(`DELETE FROM deliveries WHERE target_kind = ? AND target_id = ? AND status != 'pending' AND id NOT IN
        (SELECT id FROM deliveries WHERE target_kind = ? AND target_id = ? ORDER BY id DESC LIMIT ?)`).bind(kind, id, kind, id, KEEP_PER_TARGET).run();
    }
    if (due.results.length === 50) this.again = true;
    const next = await db.prepare("SELECT MIN(next_at) AS at FROM deliveries WHERE status = 'pending'").first<{ at: number | null }>();
    if (next?.at) await this.ctx.storage.setAlarm(Math.max(next.at, Date.now() + 1000));
  }
}

/** LaunchDarkly's webhook request: the audit entry as JSON, signed with X-LD-Signature when there is a secret. */
export async function webhookRequest(hook: any, row: AuditRow, origin: string) {
  const body = JSON.stringify(ldAuditEntry(row, origin));
  const headers: Record<string, string> = { 'Content-Type': 'application/json', 'User-Agent': 'LaunchLightly-Webhook/1' };
  if (hook.secret) headers['X-LD-Signature'] = await hmac(hook.secret, body);
  if (hook.bearer_token) headers.Authorization = `Bearer ${hook.bearer_token}`;
  return { url: hook.url as string, headers, body };
}

/** A chat or monitoring message for an audit log subscription. */
export function subscriptionRequest(sub: any, row: AuditRow, origin: string) {
  const cfg = JSON.parse(sub.config ?? '{}');
  const { title, detail } = sentenceOf(row);
  const link = ldAuditEntry(row, origin)._links.site.href;
  const json = (url: string, body: unknown, extra: Record<string, string> = {}) =>
    ({ url, headers: { 'Content-Type': 'application/json', 'User-Agent': 'LaunchLightly/1', ...extra }, body: JSON.stringify(body) });
  switch (sub.integration_key) {
    case 'slack':
      return json(cfg.url, {
        text: title,
        blocks: [{ type: 'section', text: { type: 'mrkdwn', text: `*${escapeSlack(title)}*${detail ? `\n${escapeSlack(detail)}` : ''}${link ? `\n<${link}|Open in LaunchLightly>` : ''}` } }],
      });
    case 'mattermost':
      return json(cfg.url, { text: `**${title}**${detail ? `\n${detail}` : ''}${link ? `\n[Open in LaunchLightly](${link})` : ''}`, username: 'LaunchLightly' });
    case 'msteams':
      return json(cfg.url, {
        type: 'message',
        attachments: [{
          contentType: 'application/vnd.microsoft.card.adaptive',
          content: {
            $schema: 'http://adaptivecards.io/schemas/adaptive-card.json', type: 'AdaptiveCard', version: '1.4',
            body: [{ type: 'TextBlock', text: title, weight: 'Bolder', wrap: true }, ...(detail ? [{ type: 'TextBlock', text: detail, wrap: true }] : [])],
            actions: link ? [{ type: 'Action.OpenUrl', title: 'Open in LaunchLightly', url: link }] : [],
          },
        }],
      });
    case 'datadog': {
      const host = String(cfg.hostURL || 'https://api.datadoghq.com').replace(/\/$/, '');
      const text = cfg.hideMemberDetails ? title.slice(row.actor_name.length + 1) : title;
      return json(`${host}/api/v1/events`, {
        title: text, text: detail || text, source_type_name: 'launchlightly', alert_type: 'info', date_happened: Math.floor(row.at / 1000),
        tags: ['launchlightly', `kind:${row.resource_kind}`, ...(row.project_key ? [`project:${row.project_key}`] : []), ...(row.env_key ? [`environment:${row.env_key}`] : []), `key:${row.resource_key}`],
      }, { 'DD-API-KEY': String(cfg.apiKey ?? '') });
    }
    default:
      throw new Error(`Unknown integration ${sub.integration_key}`);
  }
}

const escapeSlack = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
