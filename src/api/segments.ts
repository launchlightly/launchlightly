import type { Hono } from 'hono';
import type { SegmentConfig } from '../compile';
import { hubFor } from '../sdk/stream';
import { actorOf, allowed, apiError, AppEnv, body, C, envByKey, KEY_RE, projectByKey } from './util';
import type { MemberChanges } from '../hub';
import { applyJsonPatch } from '../semantic';
import { ValidationError } from '../compile';

function segmentJson(r: any, projectKey = '', envKey = '') {
  const cfg = JSON.parse(r.config) as SegmentConfig;
  return {
    key: r.key, name: r.name, description: r.description, version: r.version, updatedAt: r.updated_at, ...cfg,
    // Rules carry both LaunchLightly's `id` and LaunchDarkly's `_id`.
    rules: (cfg.rules ?? []).map((x) => ({ ...x, _id: x.id, clauses: x.clauses.map((cl) => ({ contextKind: 'user', ...cl, negate: !!cl.negate })) })),
    unbounded: !!r.unbounded, unboundedContextKind: r.unbounded_context_kind ?? 'user', memberCount: r.member_count ?? 0,
    // LaunchDarkly's field names for the same things.
    creationDate: r.created_at, lastModifiedDate: r.updated_at, _version: r.version, deleted: false, tags: JSON.parse(r.tags ?? '[]'),
    generation: 0, _links: { self: { href: `/api/v2/segments/${projectKey}/${envKey}/${r.key}`, type: 'application/json' } },
  };
}

async function resolve(c: C) {
  const p = await projectByKey(c.env, c.req.param('p')!);
  const e = p && await envByKey(c.env, p.id, c.req.param('e')!);
  return e ? { p, e } : null;
}

const limitOf = (c: C) => Math.max(1, Number(c.env.BIG_SEGMENT_LIMIT ?? 100000) || 100000);

/** Keys from a CSV or plain list: the first column of each line, without a header row. */
export function keysFromCsv(text: string): string[] {
  const keys: string[] = [];
  for (const [i, line] of text.split(/\r?\n/).entries()) {
    let first = line.split(',')[0]?.trim() ?? '';
    if (first.startsWith('"') && first.endsWith('"')) first = first.slice(1, -1).replace(/""/g, '"');
    if (!first) continue;
    if (i === 0 && /^(key|keys|context ?key|user ?key|contextkey|userkey|id)$/i.test(first)) continue;
    keys.push(first);
  }
  return keys;
}

async function writeSegment(c: C, r: { p: any; e: any }, key: string, b: any) {
  if (!KEY_RE.test(key)) return apiError(c, 400, 'Segment key may use letters, numbers, dots, dashes and underscores');
  const config: SegmentConfig = {
    included: b.included ?? [], excluded: b.excluded ?? [],
    includedContexts: b.includedContexts ?? [], excludedContexts: b.excludedContexts ?? [], rules: (b.rules ?? []).map((x: any) => ({ ...x, id: x.id ?? x._id ?? crypto.randomUUID() })),
  };
  config.rules = config.rules.map((x: any) => {
    const { _id, ...rest } = x;
    return { ...rest, clauses: (x.clauses ?? []).map(({ _id: _c, ...cl }: any) => cl) };
  });
  const res = await hubFor(c.env, r.e.id).upsertSegment(r.e.id, key, {
    name: b.name || key, description: b.description ?? '', config, unbounded: !!b.unbounded, unboundedContextKind: b.unboundedContextKind,
  }, b.version ?? null, actorOf(c), b.comment ?? '');
  if (!res.ok) return apiError(c, (res as any).status, (res as any).error);
  if (Array.isArray(b.tags)) await c.env.DB.prepare('UPDATE segments SET tags = ? WHERE env_id = ? AND key = ?').bind(JSON.stringify(b.tags.map(String)), r.e.id, key).run();
  const row = await c.env.DB.prepare('SELECT * FROM segments WHERE env_id = ? AND key = ?').bind(r.e.id, key).first<any>();
  return c.json(segmentJson(row, r.p.key, r.e.key));
}

async function changeMembers(c: C, changes: MemberChanges, comment = '') {
  if (!allowed(c, 'writer')) return apiError(c, 403, 'Readers cannot change segments');
  const r = await resolve(c);
  if (!r) return apiError(c, 404, 'Environment not found');
  const res = await hubFor(c.env, r.e.id).updateBigMembers(r.e.id, c.req.param('s')!, changes, limitOf(c), actorOf(c), comment);
  if (!res.ok) return apiError(c, (res as any).status, (res as any).error);
  return c.json((res as any).value);
}

export function registerSegmentRoutes(app: Hono<AppEnv>) {
  app.get('/api/v2/segments/:p/:e', async (c) => {
    const r = await resolve(c as C);
    if (!r) return apiError(c as C, 404, 'Environment not found');
    const rows = await c.env.DB.prepare('SELECT * FROM segments WHERE env_id = ? ORDER BY key').bind(r.e.id).all<any>();
    const items = rows.results.map((x) => segmentJson(x, r.p.key, r.e.key));
    return c.json({ items, totalCount: items.length });
  });

  app.get('/api/v2/segments/:p/:e/:s', async (c) => {
    const r = await resolve(c as C);
    if (!r) return apiError(c as C, 404, 'Environment not found');
    const row = await c.env.DB.prepare('SELECT * FROM segments WHERE env_id = ? AND key = ?').bind(r.e.id, c.req.param('s')).first<any>();
    return row ? c.json(segmentJson(row, r.p.key, r.e.key)) : apiError(c as C, 404, 'Segment not found');
  });

  // Create (LaunchDarkly's POST shape: { key, name, description, unbounded, unboundedContextKind }).
  app.post('/api/v2/segments/:p/:e', async (c) => {
    if (!allowed(c as C, 'writer')) return apiError(c as C, 403, 'Readers cannot change segments');
    const r = await resolve(c as C);
    if (!r) return apiError(c as C, 404, 'Environment not found');
    const b = await body<any>(c as C);
    if (!b?.key) return apiError(c as C, 400, 'Send { key, name }');
    if (await c.env.DB.prepare('SELECT 1 FROM segments WHERE env_id = ? AND key = ?').bind(r.e.id, b.key).first()) return apiError(c as C, 409, 'A segment with this key already exists');
    const res = await writeSegment(c as C, r, b.key, b);
    return res.status === 200 ? c.json(await res.json(), 201) : res;
  });

  // Create or replace. Send the version you loaded to avoid overwriting someone else's change.
  app.put('/api/v2/segments/:p/:e/:s', async (c) => {
    if (!allowed(c as C, 'writer')) return apiError(c as C, 403, 'Readers cannot change segments');
    const r = await resolve(c as C);
    if (!r) return apiError(c as C, 404, 'Environment not found');
    const b = await body<any>(c as C);
    if (!b) return apiError(c as C, 400, 'Send JSON');
    return writeSegment(c as C, r, c.req.param('s')!, b);
  });

  // PATCH with JSON Patch ([ops] or { patch, comment }) against the GET document, or plain fields.
  app.patch('/api/v2/segments/:p/:e/:s', async (c) => {
    if (!allowed(c as C, 'writer')) return apiError(c as C, 403, 'Readers cannot change segments');
    const r = await resolve(c as C);
    if (!r) return apiError(c as C, 404, 'Environment not found');
    const row = await c.env.DB.prepare('SELECT * FROM segments WHERE env_id = ? AND key = ?').bind(r.e.id, c.req.param('s')).first<any>();
    if (!row) return apiError(c as C, 404, 'Segment not found');
    const raw = await body<any>(c as C);
    const doc = segmentJson(row, r.p.key, r.e.key);
    const ops = Array.isArray(raw) ? raw : Array.isArray(raw?.patch) ? raw.patch : null;
    let next: any;
    try { next = ops ? applyJsonPatch(doc, ops) : { ...doc, ...(raw ?? {}) }; } catch (e) {
      if (e instanceof ValidationError) return apiError(c as C, 400, e.message);
      throw e;
    }
    if (next.key !== doc.key || next.unbounded !== doc.unbounded) return apiError(c as C, 400, 'key and unbounded cannot be changed');
    return writeSegment(c as C, r, row.key, { ...next, version: row.version, comment: raw?.comment ?? '' });
  });

  app.delete('/api/v2/segments/:p/:e/:s', async (c) => {
    if (!allowed(c as C, 'writer')) return apiError(c as C, 403, 'Readers cannot delete segments');
    const r = await resolve(c as C);
    if (!r) return apiError(c as C, 404, 'Environment not found');
    const res = await hubFor(c.env, r.e.id).deleteSegment(r.e.id, c.req.param('s')!, actorOf(c as C), '');
    if (!res.ok) return apiError(c as C, (res as any).status, (res as any).error);
    return c.body(null, 204);
  });

  // ---- big segment members ----
  // LaunchDarkly's shape: { included: { add, remove }, excluded: { add, remove } }. `/users` is the older path.
  for (const path of ['/api/v2/segments/:p/:e/:s/contexts', '/api/v2/segments/:p/:e/:s/users']) {
    app.post(path, async (c) => {
      const b = await body<MemberChanges & { comment?: string }>(c as C);
      if (!b) return apiError(c as C, 400, 'Send { included: { add, remove }, excluded: { add, remove } }');
      return changeMembers(c as C, { included: b.included, excluded: b.excluded }, b.comment);
    });
    app.get(path, async (c) => {
      const r = await resolve(c as C);
      if (!r) return apiError(c as C, 404, 'Environment not found');
      const which = c.req.query('excluded') === 'true' ? 'excluded' : 'included';
      const res = await hubFor(c.env, r.e.id).bigMembers(r.e.id, c.req.param('s')!, which,
        Math.max(0, Number(c.req.query('offset') ?? 0) || 0), Math.min(1000, Math.max(1, Number(c.req.query('limit') ?? 100) || 100)));
      if (!res) return apiError(c as C, 404, 'Big segment not found');
      return c.json({ ...res, totalCount: res.total });
    });
    app.get(`${path}/:key`, async (c) => {
      const r = await resolve(c as C);
      if (!r) return apiError(c as C, 404, 'Environment not found');
      const m = await hubFor(c.env, r.e.id).bigMembership(r.e.id, c.req.param('s')!, c.req.param('key')!);
      if (!m) return apiError(c as C, 404, 'Big segment not found');
      return c.json({ contextKey: c.req.param('key'), userKey: c.req.param('key'), ...m });
    });
  }

  // Upload members from a CSV (first column, one key per row). Either multipart with a
  // `file` field and optional `mode` (merge | replace), JSON { csv, mode }, or the CSV as the body.
  app.post('/api/v2/segments/:p/:e/:s/imports', async (c) => {
    let text = '';
    let mode = c.req.query('mode') ?? 'merge';
    let excluded = c.req.query('excluded') === 'true';
    const ct = c.req.header('Content-Type') ?? '';
    if (ct.includes('multipart/form-data')) {
      const form = await c.req.formData();
      const file = form.get('file');
      if (file && typeof file !== 'string') text = await (file as File).text();
      else if (typeof file === 'string') text = file;
      mode = String(form.get('mode') ?? mode);
      excluded = String(form.get('excluded') ?? excluded) === 'true';
    } else if (ct.includes('application/json')) {
      // The dashboard sends JSON: { csv, mode, excluded }.
      const b = await body<{ csv?: string; mode?: string; excluded?: boolean }>(c as C);
      text = b?.csv ?? '';
      mode = b?.mode ?? mode;
      excluded = !!b?.excluded;
    } else {
      text = await c.req.text();
    }
    const keys = keysFromCsv(text);
    if (!keys.length) return apiError(c as C, 400, 'The file has no keys');
    if (mode !== 'merge' && mode !== 'replace') return apiError(c as C, 400, 'mode must be merge or replace');
    const res = await changeMembers(c as C, {
      replace: mode === 'replace', ...(excluded ? { excluded: { add: keys } } : { included: { add: keys } }),
    }, `Imported ${keys.length} keys from a file (${mode})`);
    if (res.status !== 200) return res;
    const counts = await res.json<any>();
    return c.json({ id: crypto.randomUUID(), status: 'complete', mode, keysInFile: keys.length, ...counts }, 201);
  });

  // Download members as CSV.
  app.get('/api/v2/segments/:p/:e/:s/export', async (c) => {
    const r = await resolve(c as C);
    if (!r) return apiError(c as C, 404, 'Environment not found');
    const hub = hubFor(c.env, r.e.id);
    const inc = await hub.bigMembers(r.e.id, c.req.param('s')!, 'included', 0, Number.MAX_SAFE_INTEGER);
    const exc = await hub.bigMembers(r.e.id, c.req.param('s')!, 'excluded', 0, Number.MAX_SAFE_INTEGER);
    if (!inc || !exc) return apiError(c as C, 404, 'Big segment not found');
    const q = (k: string) => (/[",\n]/.test(k) ? `"${k.replace(/"/g, '""')}"` : k);
    const csv = ['key,status', ...inc.items.map((k) => `${q(k)},included`), ...exc.items.map((k) => `${q(k)},excluded`)].join('\n');
    return c.body(csv, 200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${c.req.param('s')}.csv"` });
  });
}
