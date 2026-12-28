import type { Hono } from 'hono';
import { newId, now } from '../crypto';
import { ValidationError, FlagEnvConfig } from '../compile';
import { applyEnvInstructions, ENV_INSTRUCTIONS, Instruction } from '../semantic';
import { approvalRequired, writeEnv } from './flags';
import { fromLdEnvConfig, ldMember } from './ldshape';
import { flagRes, validatePolicy } from './policy';
import { actorOf, allowed, apiError, AppEnv, auditStmt, authorize, body, C, envByKey, KEY_RE, projectByKey } from './util';

// Custom roles, teams and approval requests, in LaunchDarkly's REST API shapes.

const link = (href: string) => ({ href, type: 'application/json' });

// ---- custom roles ----

function roleJson(r: any) {
  return {
    _id: r.key, _links: { self: link(`/api/v2/roles/${r.key}`) }, key: r.key, name: r.name, description: r.description,
    policy: JSON.parse(r.policy), basePermissions: r.base_permissions, _access: undefined,
  };
}

// ---- teams ----

async function teamJson(c: C, t: any) {
  const [members, roles] = await c.env.DB.batch([
    c.env.DB.prepare('SELECT COUNT(*) AS n FROM team_members WHERE team_id = ?').bind(t.id),
    c.env.DB.prepare('SELECT key, name FROM custom_roles WHERE key IN (SELECT value FROM json_each(?))').bind(t.custom_roles),
  ]);
  const maint: string[] = JSON.parse(t.maintainers);
  return {
    key: t.key, name: t.name, description: t.description, _creationDate: t.created_at, _lastModified: t.updated_at, _version: 1,
    _links: { self: link(`/api/v2/teams/${t.key}`) },
    roles: { items: (roles.results as any[]).map((r) => ({ key: r.key, name: r.name })), totalCount: roles.results.length },
    members: { totalCount: (members.results[0] as any)?.n ?? 0 },
    projects: { items: [], totalCount: 0 },
    maintainers: { items: maint.map((id) => ({ _id: id })), totalCount: maint.length },
    customRoleKeys: JSON.parse(t.custom_roles),
  };
}

async function teamByKey(c: C, key: string) {
  return c.env.DB.prepare('SELECT * FROM teams WHERE key = ?').bind(key).first<any>();
}

/** LaunchDarkly's team semantic patch instructions. */
async function applyTeamInstructions(c: C, t: any, instructions: any[]) {
  let name = t.name, description = t.description;
  let roles = new Set<string>(JSON.parse(t.custom_roles));
  let maint = new Set<string>(JSON.parse(t.maintainers));
  const add: string[] = [], remove: string[] = [];
  for (const i of instructions) {
    switch (i.kind) {
      case 'updateName': name = String(i.value ?? name); break;
      case 'updateDescription': description = String(i.value ?? ''); break;
      case 'addMembers': add.push(...(i.values ?? [])); break;
      case 'removeMembers': remove.push(...(i.values ?? [])); break;
      case 'addCustomRoles': for (const k of i.values ?? []) roles.add(k); break;
      case 'removeCustomRoles': for (const k of i.values ?? []) roles.delete(k); break;
      case 'addPermissionGrants': for (const id of i.memberIDs ?? []) maint.add(id); break;
      case 'removePermissionGrants': for (const id of i.memberIDs ?? []) maint.delete(id); break;
      case 'replaceRoleAttributes': break;
      default: throw new ValidationError(`Unsupported team instruction: ${i.kind}`);
    }
  }
  const known = await c.env.DB.prepare('SELECT key FROM custom_roles WHERE key IN (SELECT value FROM json_each(?))').bind(JSON.stringify([...roles])).all<any>();
  if (known.results.length !== roles.size) throw new ValidationError('A custom role does not exist');
  const stmts = [
    c.env.DB.prepare('UPDATE teams SET name = ?, description = ?, custom_roles = ?, maintainers = ?, updated_at = ? WHERE id = ?')
      .bind(name, description, JSON.stringify([...roles]), JSON.stringify([...maint]), now(), t.id),
    ...add.map((id) => c.env.DB.prepare('INSERT OR IGNORE INTO team_members (team_id, user_id) SELECT ?, id FROM users WHERE id = ?').bind(t.id, id)),
    ...remove.map((id) => c.env.DB.prepare('DELETE FROM team_members WHERE team_id = ? AND user_id = ?').bind(t.id, id)),
  ];
  await c.env.DB.batch(stmts);
}

// ---- approvals ----

function approvalJson(a: any, reviews: any[]) {
  return {
    _id: a.id, _version: 1, creationDate: a.created_at, serviceKind: 'launchdarkly', requestorId: a.requestor_id, requestorName: a.requestor_name,
    description: a.description, reviewStatus: a.review_status, status: a.status,
    allReviews: reviews.map((r) => ({ _id: `${a.id}-${r.created_at}`, kind: r.kind, creationDate: r.created_at, comment: r.comment, memberId: r.member_id, memberName: r.member_name })),
    notifyMemberIds: JSON.parse(a.notify), appliedDate: a.applied_at ?? undefined, appliedByMemberId: a.applied_by ?? undefined,
    instructions: a.instructions ? JSON.parse(a.instructions) : [], config: a.config ? JSON.parse(a.config) : undefined, flagKey: a.flag_key,
    result: a.result ?? undefined, conflicts: [], executionDate: undefined, operatingOnId: undefined, integrationMetadata: undefined,
    _links: {},
  };
}

export function registerAccessRoutes(app: Hono<AppEnv>) {
  // ---- custom roles ----
  app.get('/api/v2/roles', async (c) => {
    const rows = await c.env.DB.prepare('SELECT * FROM custom_roles ORDER BY key').all<any>();
    return c.json({ items: rows.results.map(roleJson), totalCount: rows.results.length, _links: { self: link('/api/v2/roles') } });
  });
  app.get('/api/v2/roles/:key', async (c) => {
    const r = await c.env.DB.prepare('SELECT * FROM custom_roles WHERE key = ?').bind(c.req.param('key')).first<any>();
    return r ? c.json(roleJson(r)) : apiError(c as C, 404, 'Custom role not found');
  });
  app.post('/api/v2/roles', async (c) => {
    if (!allowed(c as C, 'admin')) return apiError(c as C, 403, 'Only admins can create roles');
    const b = await body<any>(c as C);
    if (!b || !KEY_RE.test(b.key ?? '')) return apiError(c as C, 400, 'Role key may use letters, numbers, dots, dashes and underscores');
    const err = validatePolicy(b.policy);
    if (err) return apiError(c as C, 400, err);
    if (await c.env.DB.prepare('SELECT 1 FROM custom_roles WHERE key = ?').bind(b.key).first()) return apiError(c as C, 409, 'A role with this key already exists');
    const base = b.basePermissions === 'no_access' ? 'no_access' : 'reader';
    await c.env.DB.batch([
      c.env.DB.prepare('INSERT INTO custom_roles (id, key, name, description, base_permissions, policy, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .bind(newId(), b.key, b.name || b.key, b.description ?? '', base, JSON.stringify(b.policy), now(), now()),
      auditStmt(c.env, actorOf(c as C), null, null, 'role', b.key, 'create', '', undefined, b),
    ]);
    return c.json(roleJson(await c.env.DB.prepare('SELECT * FROM custom_roles WHERE key = ?').bind(b.key).first<any>()), 201);
  });
  app.patch('/api/v2/roles/:key', async (c) => {
    if (!allowed(c as C, 'admin')) return apiError(c as C, 403, 'Only admins can change roles');
    const r = await c.env.DB.prepare('SELECT * FROM custom_roles WHERE key = ?').bind(c.req.param('key')).first<any>();
    if (!r) return apiError(c as C, 404, 'Custom role not found');
    const raw = await body<any>(c as C);
    const cur: any = roleJson(r);
    const ops = Array.isArray(raw) ? raw : Array.isArray(raw?.patch) ? raw.patch : null;
    if (ops) for (const op of ops) {
      const path = String(op.path).replace(/^\//, '');
      if ((op.op === 'replace' || op.op === 'add') && !path.includes('/')) cur[path] = op.value;
      else if (op.op === 'add' && path === 'policy/-') cur.policy.push(op.value);
      else return apiError(c as C, 400, `Unsupported patch path ${op.path}`);
    } else Object.assign(cur, raw ?? {});
    const err = validatePolicy(cur.policy);
    if (err) return apiError(c as C, 400, err);
    await c.env.DB.batch([
      c.env.DB.prepare('UPDATE custom_roles SET name = ?, description = ?, policy = ?, base_permissions = ?, updated_at = ? WHERE id = ?')
        .bind(cur.name, cur.description ?? '', JSON.stringify(cur.policy), cur.basePermissions === 'no_access' ? 'no_access' : 'reader', now(), r.id),
      auditStmt(c.env, actorOf(c as C), null, null, 'role', r.key, 'update', '', roleJson(r), cur),
    ]);
    return c.json(roleJson(await c.env.DB.prepare('SELECT * FROM custom_roles WHERE id = ?').bind(r.id).first<any>()));
  });
  app.delete('/api/v2/roles/:key', async (c) => {
    if (!allowed(c as C, 'admin')) return apiError(c as C, 403, 'Only admins can delete roles');
    const r = await c.env.DB.prepare('SELECT * FROM custom_roles WHERE key = ?').bind(c.req.param('key')).first<any>();
    if (!r) return apiError(c as C, 404, 'Custom role not found');
    const used = await c.env.DB.prepare(`SELECT (SELECT COUNT(*) FROM users WHERE EXISTS (SELECT 1 FROM json_each(users.custom_roles) WHERE value = ?))
      + (SELECT COUNT(*) FROM teams WHERE EXISTS (SELECT 1 FROM json_each(teams.custom_roles) WHERE value = ?)) AS n`).bind(r.key, r.key).first<any>();
    if (used?.n) return apiError(c as C, 400, 'Members or teams still have this role');
    await c.env.DB.batch([
      c.env.DB.prepare('DELETE FROM custom_roles WHERE id = ?').bind(r.id),
      auditStmt(c.env, actorOf(c as C), null, null, 'role', r.key, 'delete', '', roleJson(r), null),
    ]);
    return c.body(null, 204);
  });

  // ---- teams ----
  app.get('/api/v2/teams', async (c) => {
    const rows = await c.env.DB.prepare('SELECT * FROM teams ORDER BY key').all<any>();
    const items = [];
    for (const t of rows.results) items.push(await teamJson(c as C, t));
    return c.json({ items, totalCount: items.length, _links: { self: link('/api/v2/teams') } });
  });
  app.get('/api/v2/teams/:key', async (c) => {
    const t = await teamByKey(c as C, c.req.param('key')!);
    return t ? c.json(await teamJson(c as C, t)) : apiError(c as C, 404, 'Team not found');
  });
  app.get('/api/v2/teams/:key/maintainers', async (c) => {
    const t = await teamByKey(c as C, c.req.param('key')!);
    if (!t) return apiError(c as C, 404, 'Team not found');
    const ids: string[] = JSON.parse(t.maintainers);
    const rows = ids.length ? (await c.env.DB.prepare('SELECT * FROM users WHERE id IN (SELECT value FROM json_each(?))').bind(t.maintainers).all<any>()).results : [];
    const items = rows.map((u) => ({ _id: u.id, _links: { self: link(`/api/v2/members/${u.id}`) }, role: u.role, email: u.email, firstName: u.first_name ?? u.name, lastName: u.last_name ?? '' }));
    return c.json({ items, totalCount: items.length, _links: {} });
  });
  app.get('/api/v2/teams/:key/roles', async (c) => {
    const t = await teamByKey(c as C, c.req.param('key')!);
    if (!t) return apiError(c as C, 404, 'Team not found');
    const rows = await c.env.DB.prepare('SELECT key, name FROM custom_roles WHERE key IN (SELECT value FROM json_each(?)) ORDER BY key').bind(t.custom_roles).all<any>();
    const all = rows.results.map((r: any) => ({ key: r.key, name: r.name, projects: { items: [], totalCount: 0 }, appliedOn: t.updated_at }));
    const offset = Math.max(0, Number(c.req.query('offset') ?? 0) || 0), limit = Math.max(1, Number(c.req.query('limit') ?? 100) || 100);
    return c.json({ items: all.slice(offset, offset + limit), totalCount: all.length, _links: {} });
  });

  app.post('/api/v2/teams', async (c) => {
    if (!allowed(c as C, 'admin')) return apiError(c as C, 403, 'Only admins can create teams');
    const b = await body<any>(c as C);
    if (!b || !KEY_RE.test(b.key ?? '')) return apiError(c as C, 400, 'Team key may use letters, numbers, dots, dashes and underscores');
    if (await teamByKey(c as C, b.key)) return apiError(c as C, 409, 'A team with this key already exists');
    const id = newId();
    await c.env.DB.prepare('INSERT INTO teams (id, key, name, description, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').bind(id, b.key, b.name || b.key, b.description ?? '', now(), now()).run();
    const t = await teamByKey(c as C, b.key);
    try {
      await applyTeamInstructions(c as C, t, [
        { kind: 'addMembers', values: b.memberIDs ?? [] }, { kind: 'addCustomRoles', values: b.customRoleKeys ?? [] },
        ...((b.permissionGrants ?? []) as any[]).map((g) => ({ kind: 'addPermissionGrants', memberIDs: g.memberIDs ?? [] })),
      ]);
    } catch (e) {
      await c.env.DB.prepare('DELETE FROM teams WHERE id = ?').bind(id).run();
      if (e instanceof ValidationError) return apiError(c as C, 400, e.message);
      throw e;
    }
    await auditStmt(c.env, actorOf(c as C), null, null, 'team', b.key, 'create', '', undefined, b).run();
    return c.json(await teamJson(c as C, await teamByKey(c as C, b.key)), 201);
  });
  app.patch('/api/v2/teams/:key', async (c) => {
    const t = await teamByKey(c as C, c.req.param('key')!);
    if (!t) return apiError(c as C, 404, 'Team not found');
    const me = c.get('user');
    if (!allowed(c as C, 'admin') && !JSON.parse(t.maintainers).includes(me.id)) return apiError(c as C, 403, 'Only admins and team maintainers can change teams');
    const b = await body<any>(c as C);
    if (!Array.isArray(b?.instructions)) return apiError(c as C, 400, 'Send { instructions: [...] }');
    try { await applyTeamInstructions(c as C, t, b.instructions); } catch (e) {
      if (e instanceof ValidationError) return apiError(c as C, 400, e.message);
      throw e;
    }
    await auditStmt(c.env, actorOf(c as C), null, null, 'team', t.key, 'update', b.comment ?? '', undefined, b.instructions).run();
    return c.json(await teamJson(c as C, await teamByKey(c as C, t.key)));
  });
  app.delete('/api/v2/teams/:key', async (c) => {
    if (!allowed(c as C, 'admin')) return apiError(c as C, 403, 'Only admins can delete teams');
    const t = await teamByKey(c as C, c.req.param('key')!);
    if (!t) return apiError(c as C, 404, 'Team not found');
    await c.env.DB.batch([
      c.env.DB.prepare('DELETE FROM teams WHERE id = ?').bind(t.id),
      auditStmt(c.env, actorOf(c as C), null, null, 'team', t.key, 'delete', '', { key: t.key, name: t.name }, null),
    ]);
    return c.body(null, 204);
  });

  // ---- approval requests on one flag in one environment ----
  const base = '/api/v2/projects/:p/flags/:f/environments/:e/approval-requests';
  const load = async (c: C) => {
    const p = await projectByKey(c.env, c.req.param('p')!);
    const f = p && await c.env.DB.prepare('SELECT * FROM flags WHERE project_id = ? AND key = ?').bind(p.id, c.req.param('f')).first<any>();
    const e = f && await envByKey(c.env, p.id, c.req.param('e')!);
    return e ? { p, f, e } : null;
  };
  const one = async (c: C, envId: string, id: string) => {
    const a = await c.env.DB.prepare('SELECT * FROM approval_requests WHERE id = ? AND env_id = ?').bind(id, envId).first<any>();
    if (!a) return null;
    const reviews = await c.env.DB.prepare('SELECT * FROM approval_reviews WHERE request_id = ? ORDER BY created_at').bind(id).all<any>();
    return { a, reviews: reviews.results };
  };

  app.get(base, async (c) => {
    const r = await load(c as C);
    if (!r) return apiError(c as C, 404, 'Flag or environment not found');
    const rows = await c.env.DB.prepare('SELECT * FROM approval_requests WHERE env_id = ? AND flag_key = ? ORDER BY created_at DESC LIMIT 100').bind(r.e.id, r.f.key).all<any>();
    const items = [];
    for (const a of rows.results) items.push(approvalJson(a, (await c.env.DB.prepare('SELECT * FROM approval_reviews WHERE request_id = ?').bind(a.id).all<any>()).results));
    return c.json({ items, totalCount: items.length, _links: {} });
  });

  app.post(base, async (c) => {
    const r = await load(c as C);
    if (!r) return apiError(c as C, 404, 'Flag or environment not found');
    if (!authorize(c as C, 'writer', ['createApprovalRequest'], flagRes(r.p, r.e, r.f))) return apiError(c as C, 403, 'Your role does not allow requesting changes to this flag');
    const b = await body<{ description?: string; instructions?: Instruction[]; config?: any; notifyMemberIds?: string[]; comment?: string }>(c as C);
    if (!b) return apiError(c as C, 400, 'Send JSON');
    const fe = await c.env.DB.prepare('SELECT config, version FROM flag_envs WHERE flag_id = ? AND env_id = ?').bind(r.f.id, r.e.id).first<any>();
    if (b.instructions) {
      if (!Array.isArray(b.instructions) || !b.instructions.length || b.instructions.some((i) => !(ENV_INSTRUCTIONS as readonly string[]).includes(i.kind))) {
        return apiError(c as C, 400, `instructions must use: ${ENV_INSTRUCTIONS.join(', ')}`);
      }
      try { applyEnvInstructions(JSON.parse(fe.config), b.instructions, r.f.id); } catch (e) {
        if (e instanceof ValidationError) return apiError(c as C, 400, e.message);
        throw e;
      }
    } else if (!b.config) return apiError(c as C, 400, 'Send instructions (semantic patch) or the whole config');
    const id = newId();
    const me = actorOf(c as C);
    await c.env.DB.batch([
      c.env.DB.prepare(`INSERT INTO approval_requests (id, env_id, flag_key, description, instructions, config, base_version, requestor_id, requestor_name, notify, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(id, r.e.id, r.f.key, b.description || b.comment || '', b.instructions ? JSON.stringify(b.instructions) : null,
          b.config ? JSON.stringify(fromLdEnvConfig(b.config)) : null, fe.version, me.id, me.name, JSON.stringify(b.notifyMemberIds ?? []), now()),
      auditStmt(c.env, me, r.p.id, r.e.id, 'flag', r.f.key, 'request-approval', b.description ?? '', undefined, { id }),
    ]);
    const x = await one(c as C, r.e.id, id);
    return c.json(approvalJson(x!.a, x!.reviews), 201);
  });

  app.get(`${base}/:id`, async (c) => {
    const r = await load(c as C);
    const x = r && await one(c as C, r.e.id, c.req.param('id')!);
    return x ? c.json(approvalJson(x.a, x.reviews)) : apiError(c as C, 404, 'Approval request not found');
  });

  app.delete(`${base}/:id`, async (c) => {
    const r = await load(c as C);
    const x = r && await one(c as C, r.e.id, c.req.param('id')!);
    if (!x) return apiError(c as C, 404, 'Approval request not found');
    if (x.a.requestor_id !== c.get('user').id && !allowed(c as C, 'admin')) return apiError(c as C, 403, 'Only the requester or an admin can delete a request');
    await c.env.DB.prepare('DELETE FROM approval_requests WHERE id = ?').bind(x.a.id).run();
    return c.body(null, 204);
  });

  app.post(`${base}/:id/reviews`, async (c) => {
    const r = await load(c as C);
    const x = r && await one(c as C, r.e.id, c.req.param('id')!);
    if (!x) return apiError(c as C, 404, 'Approval request not found');
    const b = await body<{ kind: string; comment?: string }>(c as C);
    if (!b || !['approve', 'decline', 'comment'].includes(b.kind)) return apiError(c as C, 400, 'kind must be approve, decline or comment');
    if (x.a.status !== 'pending') return apiError(c as C, 400, 'This request has already been applied');
    const me = c.get('user');
    const settings = r!.e.approval_settings ? JSON.parse(r!.e.approval_settings) : {};
    if (b.kind !== 'comment') {
      if (!authorize(c as C, 'writer', ['reviewApprovalRequest'], flagRes(r!.p, r!.e, r!.f))) return apiError(c as C, 403, 'Your role does not allow reviewing changes to this flag');
      if (x.a.requestor_id === me.id && !settings.canReviewOwnRequest) return apiError(c as C, 403, 'You cannot review your own request in this environment');
    }
    await c.env.DB.prepare('INSERT INTO approval_reviews (request_id, member_id, member_name, kind, comment, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(x.a.id, me.id, actorOf(c as C).name, b.kind, b.comment ?? '', now()).run();
    const after = await one(c as C, r!.e.id, x.a.id);
    // Latest review per member counts.
    const latest = new Map<string, string>();
    for (const rv of after!.reviews) if (rv.kind !== 'comment') latest.set(rv.member_id, rv.kind);
    const approvals = [...latest.values()].filter((k) => k === 'approve').length;
    const declined = [...latest.values()].includes('decline');
    const status = declined ? 'declined' : approvals >= Math.max(1, settings.minNumApprovals ?? 1) ? 'approved' : 'pending';
    await c.env.DB.prepare('UPDATE approval_requests SET review_status = ? WHERE id = ?').bind(status, x.a.id).run();
    const fin = await one(c as C, r!.e.id, x.a.id);
    return c.json(approvalJson(fin!.a, fin!.reviews));
  });

  app.post(`${base}/:id/apply`, async (c) => {
    const r = await load(c as C);
    const x = r && await one(c as C, r.e.id, c.req.param('id')!);
    if (!x) return apiError(c as C, 404, 'Approval request not found');
    if (!authorize(c as C, 'writer', ['applyApprovalRequest'], flagRes(r!.p, r!.e, r!.f))) return apiError(c as C, 403, 'Your role does not allow applying changes to this flag');
    const settings = r!.e.approval_settings ? JSON.parse(r!.e.approval_settings) : {};
    if (x.a.status !== 'pending') return apiError(c as C, 400, 'This request has already been applied');
    const ok = x.a.review_status === 'approved' || (x.a.review_status === 'declined' && settings.canApplyDeclinedChanges)
      || (!approvalRequired(r!.e, r!.f) && x.a.review_status !== 'declined');
    if (!ok) return apiError(c as C, 400, 'This request is not approved yet');
    const b = (await body<{ comment?: string }>(c as C)) ?? {};
    const fe = await c.env.DB.prepare('SELECT config, version FROM flag_envs WHERE flag_id = ? AND env_id = ?').bind(r!.f.id, r!.e.id).first<any>();
    let cfg: FlagEnvConfig;
    if (x.a.instructions) {
      try { cfg = applyEnvInstructions(JSON.parse(fe.config), JSON.parse(x.a.instructions), r!.f.id); } catch (e) {
        if (e instanceof ValidationError) return apiError(c as C, 400, e.message);
        throw e;
      }
    } else {
      if (fe.version !== x.a.base_version) return apiError(c as C, 409, 'The flag changed after this request was made. Create a new request from the latest version.');
      cfg = JSON.parse(x.a.config);
    }
    const res = await writeEnv(c as C, r!.p, r!.e, r!.f, cfg, null, b.comment || x.a.description || 'Approved change', 'apply-approval',
      { viaApproval: true, actor: { id: x.a.requestor_id, name: `${x.a.requestor_name} (approved, applied by ${actorOf(c as C).name})` } });
    if (res instanceof Response) {
      await c.env.DB.prepare("UPDATE approval_requests SET status = 'failed', result = ? WHERE id = ?").bind(await res.clone().text(), x.a.id).run();
      return res;
    }
    await c.env.DB.prepare("UPDATE approval_requests SET status = 'completed', applied_at = ?, applied_by = ? WHERE id = ?").bind(now(), c.get('user').id, x.a.id).run();
    const fin = await one(c as C, r!.e.id, x.a.id);
    return c.json(approvalJson(fin!.a, fin!.reviews));
  });

  // Every pending request in an environment (for the dashboard's Approvals page).
  app.get('/api/v2/projects/:p/environments/:e/approval-requests', async (c) => {
    const p = await projectByKey(c.env, c.req.param('p')!);
    const e = p && await envByKey(c.env, p.id, c.req.param('e')!);
    if (!e) return apiError(c as C, 404, 'Environment not found');
    const rows = await c.env.DB.prepare(`SELECT * FROM approval_requests WHERE env_id = ? AND (status = 'pending' OR created_at > ?) ORDER BY created_at DESC LIMIT 100`)
      .bind(e.id, now() - 14 * 86400_000).all<any>();
    const items = [];
    for (const a of rows.results) items.push(approvalJson(a, (await c.env.DB.prepare('SELECT * FROM approval_reviews WHERE request_id = ?').bind(a.id).all<any>()).results));
    return c.json({ items, totalCount: items.length });
  });
}

export { ldMember };
