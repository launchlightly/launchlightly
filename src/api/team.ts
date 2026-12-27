import type { Hono } from 'hono';
import { hashPassword, newId, now, randomHex, sha256 } from '../crypto';
import { actorOf, allowed, apiError, AppEnv, auditStmt, body, C, Role } from './util';
import { ldMember, page, wantsInternal } from './ldshape';
import { applyJsonPatch } from '../semantic';

const ROLES: Role[] = ['admin', 'writer', 'reader'];
const RANK: Record<Role, number> = { reader: 0, writer: 1, admin: 2 };

export function registerTeamRoutes(app: Hono<AppEnv>) {
  // ---- members ----
  app.get('/api/v2/members', async (c) => {
    // LaunchDarkly's filter=team:{key} (Terraform reads team members this way), plus query and role.
    const filters = Object.fromEntries((c.req.query('filter') ?? '').split(',').filter(Boolean).map((x) => { const i = x.indexOf(':'); return [x.slice(0, i), x.slice(i + 1)]; }));
    let rows = (await c.env.DB.prepare('SELECT * FROM users ORDER BY created_at').all<any>()).results;
    if (filters.team) {
      const ids = new Set((await c.env.DB.prepare('SELECT tm.user_id FROM team_members tm JOIN teams t ON t.id = tm.team_id WHERE t.key = ?').bind(filters.team).all<any>()).results.map((x) => x.user_id));
      rows = rows.filter((u) => ids.has(u.id));
    }
    if (filters.role) rows = rows.filter((u) => filters.role.split('|').includes(u.role));
    if (filters.query) rows = rows.filter((u) => u.email.includes(filters.query) || (u.name ?? '').toLowerCase().includes(filters.query.toLowerCase()));
    return c.json(page(c, rows.map(ldMember), '/api/v2/members'));
  });

  app.get('/api/v2/members/:id', async (c) => {
    const id = c.req.param('id') === 'me' ? c.get('user').id : c.req.param('id');
    const u = await c.env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(id).first<any>();
    return u ? c.json(ldMember(u)) : apiError(c as C, 404, 'Member not found');
  });

  // Adds a member with a one-time password to hand over. No email is sent.
  app.post('/api/v2/members', async (c) => {
    if (!allowed(c as C, 'admin')) return apiError(c as C, 403, 'Only admins can add members');
    const raw = await body<any>(c as C);
    // LaunchDarkly's shape: an array of { email, firstName, lastName, role }. Answers { items }.
    if (Array.isArray(raw)) {
      const items: any[] = [];
      for (const m of raw) {
        const role = m.role === 'owner' ? 'admin' : (m.role ?? 'reader');
        if (!m.email?.includes('@') || ![...ROLES, 'no_access'].includes(role)) return apiError(c as C, 400, `Check the email and role of ${m.email}`);
        const email = m.email.toLowerCase().trim();
        if (await c.env.DB.prepare('SELECT 1 FROM users WHERE email = ?').bind(email).first()) return apiError(c as C, 409, `${email} is already a member`);
        const password = randomHex(10);
        const id = newId();
        const name = [m.firstName, m.lastName].filter(Boolean).join(' ') || email;
        const roles = Array.isArray(m.customRoles) ? m.customRoles.map(String) : [];
        if (roles.length) {
          const known = await c.env.DB.prepare('SELECT COUNT(*) AS n FROM custom_roles WHERE key IN (SELECT value FROM json_each(?))').bind(JSON.stringify(roles)).first<any>();
          if (known.n !== new Set(roles).size) return apiError(c as C, 400, 'A custom role does not exist');
        }
        await c.env.DB.batch([
          c.env.DB.prepare('INSERT INTO users (id, email, name, password_hash, role, created_at, first_name, last_name, custom_roles) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
            .bind(id, email, name, await hashPassword(password), role === 'no_access' ? 'reader' : role, now(), m.firstName ?? null, m.lastName ?? null, JSON.stringify(roles)),
          auditStmt(c.env, actorOf(c as C), null, null, 'member', email, 'add', '', undefined, { email, role }),
        ]);
        const u = await c.env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(id).first<any>();
        items.push({ ...ldMember(u), temporaryPassword: password });
      }
      return c.json({ items, totalCount: items.length, _links: { self: { href: '/api/v2/members', type: 'application/json' } } }, 201);
    }
    const b = raw as { email: string; name?: string; role?: Role } | null;
    if (!b?.email?.includes('@')) return apiError(c as C, 400, 'Enter a valid email');
    const role = b.role ?? 'writer';
    if (!ROLES.includes(role)) return apiError(c as C, 400, 'Role must be admin, writer or reader');
    const email = b.email.toLowerCase().trim();
    if (await c.env.DB.prepare('SELECT 1 FROM users WHERE email = ?').bind(email).first()) return apiError(c as C, 409, 'This person is already a member');
    const password = randomHex(10);
    const id = newId();
    await c.env.DB.batch([
      c.env.DB.prepare('INSERT INTO users (id, email, name, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        .bind(id, email, (b.name || email).trim(), await hashPassword(password), role, now()),
      auditStmt(c.env, actorOf(c as C), null, null, 'member', email, 'add', '', undefined, { email, role }),
    ]);
    return c.json({ _id: id, email, role, temporaryPassword: password }, 201);
  });

  app.patch('/api/v2/members/:id', async (c) => {
    if (!allowed(c as C, 'admin')) return apiError(c as C, 403, 'Only admins can change roles');
    const u = await c.env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(c.req.param('id')).first<any>();
    if (!u) return apiError(c as C, 404, 'Member not found');
    const raw = await body<any>(c as C);
    const ops = Array.isArray(raw) ? raw : Array.isArray(raw?.patch) ? raw.patch : null;
    let b: any;
    try { b = ops ? applyJsonPatch(ldMember(u), ops) : raw; } catch (e: any) { return apiError(c as C, 400, e.message); }
    if (b?.role === 'owner') b.role = 'admin';
    if (b?.role === 'no_access') b.role = 'reader';
    if (!b || !ROLES.includes(b.role)) return apiError(c as C, 400, 'Role must be admin, writer or reader');
    if (Array.isArray(b.customRoles) && JSON.stringify(b.customRoles) !== u.custom_roles) {
      const roles = [...new Set(b.customRoles.map(String))];
      const known = await c.env.DB.prepare('SELECT COUNT(*) AS n FROM custom_roles WHERE key IN (SELECT value FROM json_each(?))').bind(JSON.stringify(roles)).first<any>();
      if (known.n !== roles.length) return apiError(c as C, 400, 'A custom role does not exist');
      await c.env.DB.batch([
        c.env.DB.prepare('UPDATE users SET custom_roles = ? WHERE id = ?').bind(JSON.stringify(roles), u.id),
        auditStmt(c.env, actorOf(c as C), null, null, 'member', u.email, 'change-custom-roles', '', JSON.parse(u.custom_roles), roles),
      ]);
    }
    if (ops && (b.firstName !== (u.first_name ?? u.name ?? '') || b.lastName !== (u.last_name ?? ''))) {
      await c.env.DB.prepare('UPDATE users SET first_name = ?, last_name = ?, name = ? WHERE id = ?')
        .bind(b.firstName ?? null, b.lastName ?? null, [b.firstName, b.lastName].filter(Boolean).join(' ') || u.email, u.id).run();
    }
    if (u.role === 'admin' && b.role !== 'admin') {
      const admins = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin'").first<{ n: number }>();
      if ((admins?.n ?? 0) <= 1) return apiError(c as C, 400, 'Keep at least one admin');
    }
    await c.env.DB.batch([
      c.env.DB.prepare('UPDATE users SET role = ? WHERE id = ?').bind(b.role, u.id),
      auditStmt(c.env, actorOf(c as C), null, null, 'member', u.email, 'change-role', '', { role: u.role }, { role: b.role }),
    ]);
    const after = await c.env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(u.id).first<any>();
    return c.json(wantsInternal(c as C) ? { _id: u.id, email: u.email, role: b.role } : ldMember(after));
  });

  app.delete('/api/v2/members/:id', async (c) => {
    if (!allowed(c as C, 'admin')) return apiError(c as C, 403, 'Only admins can remove members');
    const u = await c.env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(c.req.param('id')).first<any>();
    if (!u) return apiError(c as C, 404, 'Member not found');
    if (u.id === c.get('user').id) return apiError(c as C, 400, 'You cannot remove yourself');
    if (u.role === 'admin') {
      const admins = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin'").first<{ n: number }>();
      if ((admins?.n ?? 0) <= 1) return apiError(c as C, 400, 'Keep at least one admin');
    }
    await c.env.DB.batch([
      c.env.DB.prepare('DELETE FROM users WHERE id = ?').bind(u.id), // sessions and tokens cascade
      auditStmt(c.env, actorOf(c as C), null, null, 'member', u.email, 'remove', '', { email: u.email, role: u.role }, null),
    ]);
    return c.body(null, 204);
  });

  // ---- API access tokens (each person manages their own; admins see all) ----
  app.get('/api/v2/tokens', async (c) => {
    const me = c.get('user');
    const rows = await c.env.DB.prepare(`SELECT t.*, u.email FROM api_tokens t JOIN users u ON u.id = t.user_id
      ${me.role === 'admin' ? '' : 'WHERE t.user_id = ?'} ORDER BY t.created_at DESC`).bind(...(me.role === 'admin' ? [] : [me.id])).all<any>();
    return c.json({ items: rows.results.map((t) => ({ _id: t.id, name: t.name, role: t.role, hint: t.hint, owner: t.email, creationDate: t.created_at, lastUsed: t.last_used })) });
  });

  app.post('/api/v2/tokens', async (c) => {
    const me = c.get('user');
    if (me.via === 'token') return apiError(c as C, 403, 'Create tokens from the dashboard');
    const b = await body<{ name: string; role?: Role }>(c as C);
    if (!b?.name) return apiError(c as C, 400, 'Give the token a name');
    const role = b.role ?? me.role;
    if (!ROLES.includes(role) || RANK[role] > RANK[me.role]) return apiError(c as C, 403, 'A token cannot have more access than you');
    const token = `api-${crypto.randomUUID()}`;
    const id = newId();
    await c.env.DB.batch([
      c.env.DB.prepare('INSERT INTO api_tokens (id, name, hash, hint, role, user_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .bind(id, b.name, await sha256(token), token.slice(-6), role, me.id, now()),
      auditStmt(c.env, actorOf(c as C), null, null, 'token', b.name, 'create', '', undefined, { name: b.name, role }),
    ]);
    return c.json({ _id: id, name: b.name, role, token }, 201);
  });

  app.delete('/api/v2/tokens/:id', async (c) => {
    const me = c.get('user');
    const t = await c.env.DB.prepare('SELECT * FROM api_tokens WHERE id = ?').bind(c.req.param('id')).first<any>();
    if (!t || (t.user_id !== me.id && me.role !== 'admin')) return apiError(c as C, 404, 'Token not found');
    await c.env.DB.batch([
      c.env.DB.prepare('DELETE FROM api_tokens WHERE id = ?').bind(t.id),
      auditStmt(c.env, actorOf(c as C), null, null, 'token', t.name, 'delete', '', { name: t.name, role: t.role }, null),
    ]);
    return c.body(null, 204);
  });
}
