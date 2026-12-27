import type { Hono } from 'hono';
import { newId, now } from '../crypto';
import { actorOf, allowed, apiError, AppEnv, auditStmt, body, C, projectByKey } from './util';

// Code references: the API that LaunchDarkly's ld-find-code-refs reports to (repositories,
// branches with the lines that mention each flag, and "extinctions" when a flag stops
// being referenced), plus a per-flag view for the dashboard.

const BASE = '/api/v2/code-refs/repositories';
const link = (href: string) => ({ href, type: 'application/json' });

function repoJson(r: any, branches?: any[]) {
  return {
    name: r.name, type: r.type, sourceLink: r.source_link, commitUrlTemplate: r.commit_url_template, hunkUrlTemplate: r.hunk_url_template,
    defaultBranch: r.default_branch, enabled: !!r.enabled, version: r.version, _links: { self: link(`${BASE}/${encodeURIComponent(r.name)}`) },
    ...(branches ? { branches } : {}),
  };
}

function branchJson(b: any, withRefs = true) {
  return {
    name: b.name, head: b.head, updateSequenceId: b.update_sequence_id ?? undefined, syncTime: b.sync_time,
    ...(withRefs ? { references: JSON.parse(b.refs) } : {}), _links: {},
  };
}

async function repoByName(c: C, name: string) {
  return c.env.DB.prepare('SELECT * FROM coderef_repos WHERE name = ?').bind(name).first<any>();
}

const repoFields = (b: any, cur: any = {}) => ({
  type: b.type ?? cur.type ?? 'custom', source_link: b.sourceLink ?? cur.source_link ?? '', commit_url_template: b.commitUrlTemplate ?? cur.commit_url_template ?? '',
  hunk_url_template: b.hunkUrlTemplate ?? cur.hunk_url_template ?? '', default_branch: b.defaultBranch ?? cur.default_branch ?? 'main',
  enabled: b.enabled === undefined ? (cur.enabled ?? 1) : b.enabled ? 1 : 0,
});

export function registerCodeRefRoutes(app: Hono<AppEnv>) {
  app.get(BASE, async (c) => {
    const rows = await c.env.DB.prepare('SELECT * FROM coderef_repos ORDER BY name').all<any>();
    const withBranches = c.req.query('withBranches') !== undefined;
    const items = [];
    for (const r of rows.results) {
      const branches = withBranches ? (await c.env.DB.prepare('SELECT * FROM coderef_branches WHERE repo_id = ?').bind(r.id).all<any>()).results.map((b) => branchJson(b, c.req.query('withReferencesForDefaultBranch') !== undefined && b.name === r.default_branch)) : undefined;
      items.push(repoJson(r, branches));
    }
    return c.json({ items, _links: { self: link(BASE) } });
  });

  app.post(BASE, async (c) => {
    if (!allowed(c as C, 'writer')) return apiError(c as C, 403, 'Readers cannot add repositories');
    const b = await body<any>(c as C);
    if (!b?.name) return apiError(c as C, 400, 'Send { name }');
    if (await repoByName(c as C, b.name)) return apiError(c as C, 409, 'A repository with this name already exists');
    const f = repoFields(b);
    const id = newId();
    await c.env.DB.batch([
      c.env.DB.prepare(`INSERT INTO coderef_repos (id, name, type, source_link, commit_url_template, hunk_url_template, default_branch, enabled, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(id, b.name, f.type, f.source_link, f.commit_url_template, f.hunk_url_template, f.default_branch, f.enabled, now()),
      auditStmt(c.env, actorOf(c as C), null, null, 'code-reference-repository', b.name, 'create', '', undefined, b),
    ]);
    return c.json(repoJson(await repoByName(c as C, b.name)), 201);
  });

  app.get(`${BASE}/:repo`, async (c) => {
    const r = await repoByName(c as C, c.req.param('repo')!);
    return r ? c.json(repoJson(r)) : apiError(c as C, 404, 'Repository not found');
  });

  // JSON Merge Patch (what ld-find-code-refs sends) or JSON Patch replace ops.
  app.patch(`${BASE}/:repo`, async (c) => {
    if (!allowed(c as C, 'writer')) return apiError(c as C, 403, 'Readers cannot change repositories');
    const r = await repoByName(c as C, c.req.param('repo')!);
    if (!r) return apiError(c as C, 404, 'Repository not found');
    const raw = await body<any>(c as C);
    const b: any = {};
    if (Array.isArray(raw)) for (const op of raw) { if (op.op === 'replace' || op.op === 'add') b[String(op.path).replace(/^\//, '')] = op.value; }
    else Object.assign(b, raw ?? {});
    const f = repoFields(b, r);
    await c.env.DB.prepare(`UPDATE coderef_repos SET type = ?, source_link = ?, commit_url_template = ?, hunk_url_template = ?, default_branch = ?, enabled = ?, version = version + 1 WHERE id = ?`)
      .bind(f.type, f.source_link, f.commit_url_template, f.hunk_url_template, f.default_branch, f.enabled, r.id).run();
    return c.json(repoJson(await repoByName(c as C, r.name)));
  });

  app.delete(`${BASE}/:repo`, async (c) => {
    if (!allowed(c as C, 'writer')) return apiError(c as C, 403, 'Readers cannot delete repositories');
    const r = await repoByName(c as C, c.req.param('repo')!);
    if (!r) return apiError(c as C, 404, 'Repository not found');
    await c.env.DB.batch([
      c.env.DB.prepare('DELETE FROM coderef_repos WHERE id = ?').bind(r.id),
      auditStmt(c.env, actorOf(c as C), null, null, 'code-reference-repository', r.name, 'delete', '', repoJson(r), null),
    ]);
    return c.body(null, 204);
  });

  app.get(`${BASE}/:repo/branches`, async (c) => {
    const r = await repoByName(c as C, c.req.param('repo')!);
    if (!r) return apiError(c as C, 404, 'Repository not found');
    const rows = await c.env.DB.prepare('SELECT * FROM coderef_branches WHERE repo_id = ? ORDER BY name').bind(r.id).all<any>();
    return c.json({ items: rows.results.map((b) => branchJson(b, false)), _links: { self: link(`${BASE}/${r.name}/branches`) } });
  });

  app.get(`${BASE}/:repo/branches/:branch`, async (c) => {
    const r = await repoByName(c as C, c.req.param('repo')!);
    const b = r && await c.env.DB.prepare('SELECT * FROM coderef_branches WHERE repo_id = ? AND name = ?').bind(r.id, decodeURIComponent(c.req.param('branch')!)).first<any>();
    return b ? c.json(branchJson(b)) : apiError(c as C, 404, 'Branch not found');
  });

  // Replace a branch's references. updateSequenceId (when sent) must not go backwards.
  app.put(`${BASE}/:repo/branches/:branch`, async (c) => {
    if (!allowed(c as C, 'writer')) return apiError(c as C, 403, 'Readers cannot upload code references');
    const r = await repoByName(c as C, c.req.param('repo')!);
    if (!r) return apiError(c as C, 404, 'Repository not found');
    const name = decodeURIComponent(c.req.param('branch')!);
    const b = await body<any>(c as C);
    if (!b?.head) return apiError(c as C, 400, 'Send { name, head, syncTime, references }');
    const cur = await c.env.DB.prepare('SELECT update_sequence_id FROM coderef_branches WHERE repo_id = ? AND name = ?').bind(r.id, name).first<any>();
    if (cur?.update_sequence_id != null && Number.isInteger(b.updateSequenceId) && b.updateSequenceId <= cur.update_sequence_id) {
      return apiError(c as C, 409, 'updateSequenceId is not newer than the stored one');
    }
    const refs = Array.isArray(b.references) ? b.references : [];
    await c.env.DB.prepare(`INSERT INTO coderef_branches (repo_id, name, head, update_sequence_id, sync_time, refs) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT (repo_id, name) DO UPDATE SET head = excluded.head, update_sequence_id = excluded.update_sequence_id, sync_time = excluded.sync_time, refs = excluded.refs`)
      .bind(r.id, name, b.head, Number.isInteger(b.updateSequenceId) ? b.updateSequenceId : null, Number(b.syncTime) || now(), JSON.stringify(refs)).run();
    return c.body(null, 200);
  });

  app.post(`${BASE}/:repo/branches/:branch/extinction-events`, async (c) => {
    if (!allowed(c as C, 'writer')) return apiError(c as C, 403, 'Readers cannot upload code references');
    const r = await repoByName(c as C, c.req.param('repo')!);
    if (!r) return apiError(c as C, 404, 'Repository not found');
    const list = await body<any[]>(c as C);
    if (!Array.isArray(list)) return apiError(c as C, 400, 'Send a list of extinctions');
    const branch = decodeURIComponent(c.req.param('branch')!);
    const stmts = list.slice(0, 1000).map((x) => c.env.DB.prepare('INSERT INTO coderef_extinctions (repo_id, branch, revision, message, time, flag_key, proj_key) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .bind(r.id, branch, String(x.revision ?? ''), String(x.message ?? ''), Number(x.time) || now(), String(x.flagKey ?? ''), String(x.projKey ?? '')));
    if (stmts.length) await c.env.DB.batch(stmts);
    return c.body(null, 200);
  });

  app.post(`${BASE}/:repo/branch-delete-tasks`, async (c) => {
    if (!allowed(c as C, 'writer')) return apiError(c as C, 403, 'Readers cannot delete branches');
    const r = await repoByName(c as C, c.req.param('repo')!);
    if (!r) return apiError(c as C, 404, 'Repository not found');
    const names = await body<string[]>(c as C);
    if (!Array.isArray(names)) return apiError(c as C, 400, 'Send a list of branch names');
    await c.env.DB.prepare('DELETE FROM coderef_branches WHERE repo_id = ? AND name IN (SELECT value FROM json_each(?))').bind(r.id, JSON.stringify(names)).run();
    return c.body(null, 200);
  });

  app.get('/api/v2/code-refs/extinctions', async (c) => {
    const proj = c.req.query('projKey'), flag = c.req.query('flagKey');
    const rows = await c.env.DB.prepare(`SELECT x.*, r.name AS repo FROM coderef_extinctions x JOIN coderef_repos r ON r.id = x.repo_id
      WHERE (? IS NULL OR x.proj_key = ?) AND (? IS NULL OR x.flag_key = ?) ORDER BY x.time DESC LIMIT 500`).bind(proj ?? null, proj ?? null, flag ?? null, flag ?? null).all<any>();
    const items: Record<string, any[]> = {};
    for (const x of rows.results) (items[x.flag_key] ??= []).push({ revision: x.revision, message: x.message, time: x.time, projKey: x.proj_key, flagKey: x.flag_key, repoName: x.repo, branch: x.branch });
    return c.json({ items, _links: {} });
  });

  /** For each flag in a project, the repositories (default branches) that mention it. */
  async function usage(c: C, projectKey: string, flagKey?: string) {
    const rows = await c.env.DB.prepare(`SELECT r.*, b.name AS branch, b.refs, b.head, b.sync_time FROM coderef_repos r
      JOIN coderef_branches b ON b.repo_id = r.id AND b.name = r.default_branch WHERE r.enabled = 1`).all<any>();
    const out: Record<string, any[]> = {};
    for (const r of rows.results) {
      const counts = new Map<string, { hunks: number; files: Set<string>; refs: any[] }>();
      for (const file of JSON.parse(r.refs) as any[]) {
        for (const h of file.hunks ?? []) {
          if (h.projKey !== projectKey || (flagKey && h.flagKey !== flagKey)) continue;
          const cur = counts.get(h.flagKey) ?? { hunks: 0, files: new Set(), refs: [] };
          cur.hunks++; cur.files.add(file.path);
          if (flagKey) cur.refs.push({ path: file.path, startingLineNumber: h.startingLineNumber, lines: h.lines ?? '', aliases: h.aliases ?? [] });
          counts.set(h.flagKey, cur);
        }
      }
      for (const [k, v] of counts) {
        (out[k] ??= []).push({ ...repoJson(r), branch: r.branch, head: r.head, syncTime: r.sync_time, hunkCount: v.hunks, fileCount: v.files.size,
          ...(flagKey ? { references: v.refs } : {}) });
      }
    }
    return out;
  }

  // LaunchDarkly's statistics shape: { flags: { flagKey: [repository with hunkCount, fileCount] } }.
  app.get('/api/v2/code-refs/statistics/:p', async (c) => {
    const p = await projectByKey(c.env, c.req.param('p')!);
    if (!p) return apiError(c as C, 404, 'Project not found');
    return c.json({ flags: await usage(c as C, p.key, c.req.query('flagKey')), _links: {} });
  });

  app.get('/api/v2/code-refs/flags/:p/:f', async (c) => {
    const p = await projectByKey(c.env, c.req.param('p')!);
    if (!p) return apiError(c as C, 404, 'Project not found');
    const flagKey = c.req.param('f')!;
    const repos = (await usage(c as C, p.key, flagKey))[flagKey] ?? [];
    const ext = await c.env.DB.prepare(`SELECT x.*, r.name AS repo FROM coderef_extinctions x JOIN coderef_repos r ON r.id = x.repo_id
      WHERE x.proj_key = ? AND x.flag_key = ? ORDER BY x.time DESC LIMIT 20`).bind(p.key, flagKey).all<any>();
    return c.json({ repositories: repos, extinctions: ext.results.map((x) => ({ repoName: x.repo, branch: x.branch, revision: x.revision, message: x.message, time: x.time })) });
  });
}
