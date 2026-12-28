import { DurableObject } from 'cloudflare:workers';
import type { Actor, Env } from './env';
import {
  BigMembers, checkPrerequisiteCycle, compileFlag, compileSegment, segmentRefs, FlagDef, FlagEnvConfig, SegmentConfig,
  validateEnvConfig, validateSegmentConfig, ValidationError,
} from './compile';
import { now } from './crypto';
import { kickNotifier } from './integrations/notifier';
import { runDueRollouts } from './release/rollouts';
import { applyEnvInstructions, Instruction } from './semantic';

// One EnvHub per environment (addressed by idFromName(envId)). It is the only writer of
// that environment's flag targeting and segments, so versions only ever rise. It keeps
// the compiled payload in memory, mirrors it to KV for polling and edge SDKs, and pushes
// every change to subscribed edge Workers over hibernatable WebSockets.

export interface HubMessage {
  event: 'put' | 'patch' | 'delete';
  data: unknown;
}

export interface Payload {
  flags: Record<string, any>;
  segments: Record<string, any>;
}

export type HubResult<T> = { ok: true; value: T } | { ok: false; status: number; error: string };

interface FlagState { id: string; def: FlagDef; cfg: FlagEnvConfig; version: number; archived: boolean }
interface SegmentState { id: string; key: string; salt: string; cfg: SegmentConfig; version: number; big?: BigMembers }

/** Changes to a big segment's members. `replace` first removes every current member. */
export interface MemberChanges { included?: { add?: string[]; remove?: string[] }; excluded?: { add?: string[]; remove?: string[] }; replace?: boolean }

const migrationDef = (raw: string | null | undefined) => {
  if (!raw) return {};
  try { const m = JSON.parse(raw); return { migration: typeof m.checkRatio === 'number' ? { checkRatio: m.checkRatio } : {} }; } catch { return {}; }
};
const fail = (status: number, error: string): HubResult<never> => ({ ok: false, status, error });

export class EnvHub extends DurableObject<Env> {
  private envId = '';
  private projectId = '';
  private clientSideId = '';
  private version = 0;
  private flags = new Map<string, FlagState>();
  private segments = new Map<string, SegmentState>();
  private loaded = false;
  private payloadCache: Payload | null = null;
  private queue: Promise<unknown> = Promise.resolve();

  /** Runs writes one at a time, so version numbers never collide. */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async load(envId: string, force = false): Promise<boolean> {
    if (this.loaded && !force && this.envId === envId) return true;
    const db = this.env.DB;
    const envRow = await db.prepare('SELECT id, project_id, client_side_id, version FROM environments WHERE id = ?').bind(envId).first<any>();
    if (!envRow) return false;
    const [flagRows, segRows, memberRows] = await db.batch([
      db.prepare(`SELECT f.id, f.key, f.kind, f.variations, f.client_side, f.salt, f.archived, f.migration_settings, fe.config, fe.version
                  FROM flags f JOIN flag_envs fe ON fe.flag_id = f.id WHERE fe.env_id = ?`).bind(envId),
      db.prepare('SELECT id, key, salt, config, version, unbounded, unbounded_context_kind FROM segments WHERE env_id = ?').bind(envId),
      db.prepare(`SELECT m.segment_id, m.context_key, m.included FROM segment_members m JOIN segments s ON s.id = m.segment_id
                  WHERE s.env_id = ? AND s.unbounded = 1`).bind(envId),
    ]);
    this.envId = envId;
    this.projectId = envRow.project_id;
    this.clientSideId = envRow.client_side_id;
    this.version = envRow.version;
    this.flags.clear();
    this.segments.clear();
    for (const r of flagRows.results as any[]) {
      this.flags.set(r.key, {
        id: r.id,
        def: { key: r.key, kind: r.kind, variations: JSON.parse(r.variations), salt: r.salt, clientSide: JSON.parse(r.client_side), ...migrationDef(r.migration_settings) },
        cfg: JSON.parse(r.config),
        version: r.version,
        archived: !!r.archived,
      });
    }
    const bigById = new Map<string, BigMembers>();
    for (const r of segRows.results as any[]) {
      const big = r.unbounded ? { contextKind: r.unbounded_context_kind || 'user', included: new Set<string>(), excluded: new Set<string>() } : undefined;
      if (big) bigById.set(r.id, big);
      this.segments.set(r.key, { id: r.id, key: r.key, salt: r.salt, cfg: JSON.parse(r.config), version: r.version, big });
    }
    for (const m of memberRows.results as any[]) {
      const big = bigById.get(m.segment_id);
      if (big) (m.included ? big.included : big.excluded).add(m.context_key);
    }
    this.loaded = true;
    this.payloadCache = null;
    await this.ctx.storage.put('envId', envId);
    return true;
  }

  private sdkFlag(f: FlagState) {
    return compileFlag(f.def, f.cfg, f.version);
  }

  private payload(): Payload {
    if (!this.payloadCache) {
      const flags: Record<string, unknown> = {};
      for (const [k, f] of this.flags) if (!f.archived) flags[k] = this.sdkFlag(f);
      const segments: Record<string, unknown> = {};
      for (const [k, s] of this.segments) segments[k] = compileSegment(s.key, s.salt, s.cfg, s.version, s.big);
      this.payloadCache = { flags, segments };
    }
    return this.payloadCache;
  }

  private broadcast(msg: HubMessage): void {
    const text = JSON.stringify(msg);
    for (const ws of this.ctx.getWebSockets()) {
      try { ws.send(text); } catch { /* closing */ }
    }
  }

  /** After any change: mirror the payload to KV and notify subscribers. */
  private async publish(msg: HubMessage): Promise<void> {
    this.payloadCache = null;
    const payload = this.payload();
    await this.env.FLAGS_KV.put(`LD-Env-${this.clientSideId}`, JSON.stringify(payload), { metadata: { version: this.version } });
    this.broadcast(msg);
    // Scheduled changes and flag triggers write here without an API request: let webhooks know.
    kickNotifier(this.env, (p) => this.ctx.waitUntil(p));
  }

  private audit(actor: Actor, kind: string, key: string, action: string, comment: string, before: unknown, after: unknown) {
    return this.env.DB.prepare(
      `INSERT INTO audit_log (at, actor_id, actor_name, project_id, env_id, resource_kind, resource_key, action, comment, before, after)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(now(), actor.id, actor.name, this.projectId, this.envId, kind, key, action, comment ?? '',
      before === undefined ? null : JSON.stringify(before), after === undefined ? null : JSON.stringify(after));
  }

  // ---- reads ----

  async getPayload(envId: string): Promise<{ version: number; payload: Payload } | null> {
    if (!(await this.load(envId))) return null;
    return { version: this.version, payload: this.payload() };
  }

  async getFlagVersions(envId: string): Promise<Record<string, number>> {
    if (!(await this.load(envId))) return {};
    return Object.fromEntries([...this.flags].map(([k, f]) => [k, f.version]));
  }

  async stats(): Promise<{ envId: string; version: number; subscribers: number }> {
    return { envId: this.envId, version: this.version, subscribers: this.ctx.getWebSockets().length };
  }

  // ---- writes ----

  async updateFlagEnv(envId: string, flagKey: string, cfg: FlagEnvConfig, expectedVersion: number | null,
    actor: Actor, comment: string, action = 'update'): Promise<HubResult<{ version: number; config: FlagEnvConfig }>> {
    return this.serial(() => this.doUpdateFlagEnv(envId, flagKey, cfg, expectedVersion, actor, comment, action));
  }

  /** Applies semantic-patch instructions to one flag's targeting here, atomically. */
  async applyInstructions(envId: string, flagKey: string, instructions: Instruction[], expectedVersion: number | null,
    actor: Actor, comment: string): Promise<HubResult<{ version: number; config: FlagEnvConfig }>> {
    return this.serial(async () => {
      if (!(await this.load(envId))) return fail(404, 'Environment not found');
      const f = this.flags.get(flagKey);
      if (!f) return fail(404, 'Flag not found');
      let cfg: FlagEnvConfig;
      try { cfg = applyEnvInstructions(f.cfg, instructions, f.id); } catch (e) {
        if (e instanceof ValidationError) return fail(400, e.message);
        throw e;
      }
      return this.doUpdateFlagEnv(envId, flagKey, cfg, expectedVersion, actor, comment, 'semantic-patch');
    });
  }

  private async doUpdateFlagEnv(envId: string, flagKey: string, cfg: FlagEnvConfig, expectedVersion: number | null,
    actor: Actor, comment: string, action: string): Promise<HubResult<{ version: number; config: FlagEnvConfig }>> {
    {
      if (!(await this.load(envId))) return fail(404, 'Environment not found');
      const f = this.flags.get(flagKey);
      if (!f) return fail(404, 'Flag not found');
      if (expectedVersion !== null && expectedVersion !== f.version) {
        return fail(409, 'Someone else changed this flag. Reload to see the latest version.');
      }
      // The salt belongs to the environment, not to the edit: callers can't change or drop it.
      cfg = { ...cfg, salt: f.cfg.salt };
      try {
        validateEnvConfig(cfg, f.def.variations.length);
        for (const p of cfg.prerequisites) {
          const pf = this.flags.get(p.key);
          if (!pf) throw new ValidationError(`Prerequisite flag ${p.key} does not exist`);
          if (p.variation >= pf.def.variations.length) throw new ValidationError(`Prerequisite ${p.key} has no variation ${p.variation}`);
        }
        checkPrerequisiteCycle(flagKey, (k) => (k === flagKey ? cfg.prerequisites : this.flags.get(k)?.cfg.prerequisites));
        for (const r of cfg.rules) for (const c of r.clauses) {
          if (c.op === 'segmentMatch') for (const s of c.values) if (!this.segments.has(String(s))) throw new ValidationError(`Segment ${s} does not exist`);
        }
      } catch (e) {
        if (e instanceof ValidationError) return fail(400, e.message);
        throw e;
      }
      const before = f.cfg;
      const version = this.version + 1;
      await this.env.DB.batch([
        this.env.DB.prepare('UPDATE flag_envs SET config = ?, version = ?, updated_at = ? WHERE flag_id = ? AND env_id = ?')
          .bind(JSON.stringify(cfg), version, now(), f.id, envId),
        this.env.DB.prepare('UPDATE environments SET version = ? WHERE id = ?').bind(version, envId),
        this.audit(actor, 'flag', flagKey, action, comment, before, cfg),
      ]);
      this.version = version;
      f.cfg = cfg;
      f.version = version;
      if (!f.archived) await this.publish({ event: 'patch', data: { path: `/flags/${flagKey}`, data: this.sdkFlag(f) } });
      return { ok: true, value: { version, config: cfg } };
    }
  }

  /** Re-reads one flag from D1 after a project-level change (create, settings, archive, delete). */
  async refreshFlag(envId: string, flagKey: string): Promise<HubResult<{ version: number }>> {
    return this.serial(async () => {
      if (!(await this.load(envId))) return fail(404, 'Environment not found');
      const r = await this.env.DB.prepare(
        `SELECT f.id, f.key, f.kind, f.variations, f.client_side, f.salt, f.archived, f.migration_settings, fe.config
         FROM flags f JOIN flag_envs fe ON fe.flag_id = f.id WHERE fe.env_id = ? AND f.key = ? AND f.project_id = ?`,
      ).bind(envId, flagKey, this.projectId).first<any>();
      const version = this.version + 1;
      const existing = this.flags.get(flagKey);
      if (!r) {
        // Deleted: send a tombstone so SDKs drop it.
        if (!existing) return { ok: true, value: { version: this.version } };
        await this.env.DB.prepare('UPDATE environments SET version = ? WHERE id = ?').bind(version, envId).run();
        this.version = version;
        this.flags.delete(flagKey);
        await this.publish({ event: 'delete', data: { path: `/flags/${flagKey}`, version } });
        return { ok: true, value: { version } };
      }
      const state: FlagState = {
        id: r.id,
        def: { key: r.key, kind: r.kind, variations: JSON.parse(r.variations), salt: r.salt, clientSide: JSON.parse(r.client_side), ...migrationDef(r.migration_settings) },
        cfg: JSON.parse(r.config),
        version,
        archived: !!r.archived,
      };
      await this.env.DB.batch([
        this.env.DB.prepare('UPDATE flag_envs SET version = ? WHERE flag_id = ? AND env_id = ?').bind(version, r.id, envId),
        this.env.DB.prepare('UPDATE environments SET version = ? WHERE id = ?').bind(version, envId),
      ]);
      this.version = version;
      this.flags.set(flagKey, state);
      if (state.archived) {
        await this.publish({ event: 'delete', data: { path: `/flags/${flagKey}`, version } });
      } else {
        await this.publish({ event: 'patch', data: { path: `/flags/${flagKey}`, data: this.sdkFlag(state) } });
      }
      return { ok: true, value: { version } };
    });
  }

  async upsertSegment(envId: string, key: string,
    input: { name: string; description: string; config: SegmentConfig; unbounded?: boolean; unboundedContextKind?: string; salt?: string },
    expectedVersion: number | null, actor: Actor, comment: string): Promise<HubResult<{ version: number }>> {
    return this.serial(async () => {
      if (!(await this.load(envId))) return fail(404, 'Environment not found');
      try { validateSegmentConfig(input.config); } catch (e) {
        if (e instanceof ValidationError) return fail(400, e.message);
        throw e;
      }
      const pending = segmentRefs(input.config.rules);
      const seen = new Set<string>();
      while (pending.length) {
        const ref = pending.pop()!;
        if (ref === key) return fail(400, 'Segments cannot reference each other in a loop');
        if (seen.has(ref)) continue;
        seen.add(ref);
        const target = this.segments.get(ref);
        if (!target) return fail(400, `Segment ${ref} does not exist`);
        pending.push(...segmentRefs(target.cfg.rules));
      }
      const existing = this.segments.get(key);
      if (existing && expectedVersion !== null && expectedVersion !== existing.version) {
        return fail(409, 'Someone else changed this segment. Reload to see the latest version.');
      }
      const version = this.version + 1;
      const id = existing?.id ?? crypto.randomUUID();
      const salt = existing?.salt ?? input.salt ?? crypto.randomUUID().replace(/-/g, '');
      // Whether a segment is big is fixed when it is created.
      const big: BigMembers | undefined = existing ? existing.big
        : input.unbounded ? { contextKind: input.unboundedContextKind || 'user', included: new Set(), excluded: new Set() } : undefined;
      await this.env.DB.batch([
        existing
          ? this.env.DB.prepare('UPDATE segments SET name = ?, description = ?, config = ?, version = ?, updated_at = ? WHERE id = ?')
            .bind(input.name, input.description, JSON.stringify(input.config), version, now(), id)
          : this.env.DB.prepare(`INSERT INTO segments (id, env_id, key, name, description, config, salt, version, created_at, updated_at, unbounded, unbounded_context_kind)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
            .bind(id, envId, key, input.name, input.description, JSON.stringify(input.config), salt, version, now(), now(), big ? 1 : 0, big?.contextKind ?? 'user'),
        this.env.DB.prepare('UPDATE environments SET version = ? WHERE id = ?').bind(version, envId),
        this.audit(actor, 'segment', key, existing ? 'update' : 'create', comment, existing?.cfg, input.config),
      ]);
      this.version = version;
      const state = { id, key, salt, cfg: input.config, version, big };
      this.segments.set(key, state);
      await this.publish({ event: 'patch', data: { path: `/segments/${key}`, data: compileSegment(key, salt, input.config, version, big) } });
      return { ok: true, value: { version } };
    });
  }

  /**
   * Adds or removes big segment members. Keys go to D1 in chunks (as JSON arrays, so a
   * chunk is one statement), then SDKs get one patch with the merged segment.
   */
  async updateBigMembers(envId: string, key: string, changes: MemberChanges, limit: number, actor: Actor, comment: string)
    : Promise<HubResult<{ version: number; included: number; excluded: number }>> {
    return this.serial(async () => {
      if (!(await this.load(envId))) return fail(404, 'Environment not found');
      const seg = this.segments.get(key);
      if (!seg) return fail(404, 'Segment not found');
      if (!seg.big) return fail(400, 'This is not a big segment. Edit its included and excluded lists instead.');
      const clean = (a: unknown) => (Array.isArray(a) ? a.map(String).map((k) => k.trim()).filter(Boolean) : []);
      const inc = new Set(changes.replace ? [] : seg.big.included);
      const exc = new Set(changes.replace ? [] : seg.big.excluded);
      for (const k of clean(changes.included?.remove)) inc.delete(k);
      for (const k of clean(changes.excluded?.remove)) exc.delete(k);
      for (const k of clean(changes.included?.add)) { inc.add(k); exc.delete(k); }
      for (const k of clean(changes.excluded?.add)) { exc.add(k); inc.delete(k); }
      if (inc.size + exc.size > limit) return fail(400, `A big segment can hold up to ${limit} keys here (would have ${inc.size + exc.size}). Raise BIG_SEGMENT_LIMIT to allow more.`);

      const db = this.env.DB;
      const stmts: D1PreparedStatement[] = [];
      const chunks = (keys: string[]) => { const out: string[][] = []; for (let i = 0; i < keys.length; i += 2000) out.push(keys.slice(i, i + 2000)); return out; };
      const before = { included: seg.big.included.size, excluded: seg.big.excluded.size };
      const removed = [...seg.big.included, ...seg.big.excluded].filter((k) => !inc.has(k) && !exc.has(k));
      const upserts = [...[...inc].filter((k) => !seg.big!.included.has(k)).map((k) => [k, 1] as const),
        ...[...exc].filter((k) => !seg.big!.excluded.has(k)).map((k) => [k, 0] as const)];
      if (changes.replace) stmts.push(db.prepare('DELETE FROM segment_members WHERE segment_id = ?').bind(seg.id));
      else for (const c of chunks(removed)) {
        stmts.push(db.prepare('DELETE FROM segment_members WHERE segment_id = ? AND context_key IN (SELECT value FROM json_each(?))').bind(seg.id, JSON.stringify(c)));
      }
      const rows = changes.replace ? [...[...inc].map((k) => [k, 1] as const), ...[...exc].map((k) => [k, 0] as const)] : upserts;
      for (let i = 0; i < rows.length; i += 2000) {
        stmts.push(db.prepare(`INSERT INTO segment_members (segment_id, context_key, included)
          SELECT ?, json_extract(value, '$[0]'), json_extract(value, '$[1]') FROM json_each(?) WHERE true
          ON CONFLICT (segment_id, context_key) DO UPDATE SET included = excluded.included`).bind(seg.id, JSON.stringify(rows.slice(i, i + 2000))));
      }
      const version = this.version + 1;
      const after = { included: inc.size, excluded: exc.size };
      stmts.push(
        db.prepare('UPDATE segments SET version = ?, member_count = ?, updated_at = ? WHERE id = ?').bind(version, inc.size + exc.size, now(), seg.id),
        db.prepare('UPDATE environments SET version = ? WHERE id = ?').bind(version, envId),
        this.audit(actor, 'segment', key, changes.replace ? 'replace-members' : 'update-members', comment, before, after),
      );
      // D1 runs a batch as one transaction; very large changes go in several.
      for (let i = 0; i < stmts.length; i += 50) await db.batch(stmts.slice(i, i + 50));
      this.version = version;
      seg.version = version;
      seg.big = { contextKind: seg.big.contextKind, included: inc, excluded: exc };
      await this.publish({ event: 'patch', data: { path: `/segments/${key}`, data: compileSegment(key, seg.salt, seg.cfg, version, seg.big) } });
      return { ok: true, value: { version, ...after } };
    });
  }

  /** Whether a key is in a big segment (for the membership lookup API). */
  async bigMembership(envId: string, key: string, contextKey: string): Promise<{ included: boolean; excluded: boolean } | null> {
    if (!(await this.load(envId))) return null;
    const big = this.segments.get(key)?.big;
    return big ? { included: big.included.has(contextKey), excluded: big.excluded.has(contextKey) } : null;
  }

  /** Lists big segment members, sorted, a page at a time. */
  async bigMembers(envId: string, key: string, which: 'included' | 'excluded', offset: number, limit: number)
    : Promise<{ total: number; items: string[] } | null> {
    if (!(await this.load(envId))) return null;
    const big = this.segments.get(key)?.big;
    if (!big) return null;
    const all = [...big[which]].sort();
    return { total: all.length, items: all.slice(offset, offset + limit) };
  }

  async deleteSegment(envId: string, key: string, actor: Actor, comment: string): Promise<HubResult<{ version: number }>> {
    return this.serial(async () => {
      if (!(await this.load(envId))) return fail(404, 'Environment not found');
      const existing = this.segments.get(key);
      if (!existing) return fail(404, 'Segment not found');
      for (const [fk, f] of this.flags) {
        if (f.cfg.rules.some((r) => r.clauses.some((c) => c.op === 'segmentMatch' && c.values.includes(key)))) {
          return fail(400, `Flag ${fk} still uses this segment`);
        }
      }
      for (const [sk, s] of this.segments) {
        if (sk !== key && segmentRefs(s.cfg.rules).includes(key)) return fail(400, `Segment ${sk} still uses this segment`);
      }
      const version = this.version + 1;
      await this.env.DB.batch([
        this.env.DB.prepare('DELETE FROM segments WHERE id = ?').bind(existing.id),
        this.env.DB.prepare('UPDATE environments SET version = ? WHERE id = ?').bind(version, envId),
        this.audit(actor, 'segment', key, 'delete', comment, existing.cfg, null),
      ]);
      this.version = version;
      this.segments.delete(key);
      await this.publish({ event: 'delete', data: { path: `/segments/${key}`, version } });
      return { ok: true, value: { version } };
    });
  }

  /** Full reload from D1 (after imports or bulk changes); every stream gets a fresh put. */
  async reload(envId: string): Promise<boolean> {
    return this.serial(async () => {
      if (!(await this.load(envId, true))) return false;
      await this.publish({ event: 'put', data: { path: '/', data: this.payload() } });
      return true;
    });
  }

  /** Environment deleted: close every stream and forget state. */
  async shutdown(clientSideId: string): Promise<void> {
    for (const ws of this.ctx.getWebSockets()) { try { ws.close(1000, 'environment deleted'); } catch { /* */ } }
    await this.env.FLAGS_KV.delete(`LD-Env-${clientSideId}`);
    this.loaded = false;
    this.flags.clear();
    this.segments.clear();
    await this.ctx.storage.deleteAll();
  }

  // ---- live events (kept in memory while the dashboard's live view is open) ----
  private live: { seq: number; at: number; event: unknown }[] = [];
  private liveSeq = 0;

  async pushLive(events: unknown[]): Promise<void> {
    for (const event of events) this.live.push({ seq: ++this.liveSeq, at: now(), event });
    if (this.live.length > 300) this.live.splice(0, this.live.length - 300);
  }

  async liveEvents(since: number): Promise<{ seq: number; items: { seq: number; at: number; event: unknown }[] }> {
    return { seq: this.liveSeq, items: this.live.filter((e) => e.seq > since) };
  }

  // ---- scheduled changes ----

  /** Points the alarm at the next pending scheduled change for this environment. */
  async scheduleChanged(envId: string): Promise<void> {
    if (!(await this.load(envId))) return;
    const next = await this.env.DB.prepare(`SELECT MIN(at) AS at FROM (
        SELECT MIN(execute_at) AS at FROM scheduled_changes WHERE env_id = ?1 AND status = 'pending'
        UNION ALL SELECT MIN(next_at) FROM rollouts WHERE env_id = ?1 AND status = 'running')`)
      .bind(envId).first<{ at: number | null }>();
    if (next?.at) await this.ctx.storage.setAlarm(Math.max(next.at, now()));
    else await this.ctx.storage.deleteAlarm();
  }

  async alarm(): Promise<void> {
    const envId = await this.ctx.storage.get<string>('envId');
    if (!envId || !(await this.load(envId))) return;
    const due = await this.env.DB.prepare("SELECT * FROM scheduled_changes WHERE env_id = ? AND status = 'pending' AND execute_at <= ? ORDER BY execute_at")
      .bind(envId, now()).all<any>();
    for (const ch of due.results) {
      const res = await this.applyInstructions(envId, ch.flag_key, JSON.parse(ch.instructions), null,
        { id: null, name: `Scheduled change by ${ch.created_by}` }, ch.comment || 'Scheduled change');
      await this.env.DB.prepare('UPDATE scheduled_changes SET status = ?, result = ? WHERE id = ?')
        .bind(res.ok ? 'done' : 'failed', res.ok ? null : (res as any).error, ch.id).run();
    }
    // Progressive and guarded rollouts due a step or a metric check.
    await runDueRollouts(this.env, envId, async (flagKey, cfg, comment, action) => {
      const r = await this.updateFlagEnv(envId, flagKey, cfg, null, { id: null, name: 'Rollout' }, comment, action);
      return r.ok;
    });
    await this.scheduleChanged(envId);
  }

  // ---- streams ----

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === '/subscribe') {
      const envId = url.searchParams.get('env') ?? '';
      if (request.headers.get('Upgrade') !== 'websocket') return new Response('expected websocket', { status: 426 });
      if (!(await this.load(envId))) return new Response('environment not found', { status: 404 });
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      this.ctx.acceptWebSocket(server);
      server.send(JSON.stringify({ event: 'put', data: { path: '/', data: this.payload() } } satisfies HubMessage));
      return new Response(null, { status: 101, webSocket: client });
    }
    return new Response('not found', { status: 404 });
  }

  async webSocketMessage(): Promise<void> {}

  async webSocketClose(ws: WebSocket, code: number): Promise<void> {
    try { ws.close(code === 1005 ? 1000 : code, 'closing'); } catch { /* already closed */ }
  }
}
