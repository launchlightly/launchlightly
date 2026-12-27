import type { Hono } from 'hono';
import { hashPassword, newId, now, randomHex, sha256 } from '../crypto';
import { actorOf, allowed, apiError, AppEnv, auditStmt, body, C, Role } from './util';

const ROLES: Role[] = ['admin', 'writer', 'reader'];
const RANK: Record<Role, number> = { reader: 0, writer: 1, admin: 2 };

export function registerTeamRoutes(app: Hono<AppEnv>) {
  // ---- members ----
  app.get('/api/v2/members', async (c) => {
    const rows = await c.env.DB.prepare('SELECT id, email, name, role, created_at FROM users ORDER BY created_at').all<any>();
    return c.json({ items: rows.results.map((u) => ({ _id: u.id, email: u.email, name: u.name, role: u.role, creationDate: u.created_at })) });
  });

  // Adds a member with a one-time password to hand over. No email is sent.
  app.post('/api/v2/members', async (c) => {
    if (!allowed(c as C, 'admin')) return apiError(c as C, 403, 'Only admins can add members');
    const b = await body<{ email: string; name?: string; role?: Role }>(c as C);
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
    const b = await body<{ role: Role }>(c as C);
    if (!b || !ROLES.includes(b.role)) return apiError(c as C, 400, 'Role must be admin, writer or reader');
    const u = await c.env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(c.req.param('id')).first<any>();
    if (!u) return apiError(c as C, 404, 'Member not found');
    if (u.role === 'admin' && b.role !== 'admin') {
      const admins = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin'").first<{ n: number }>();
      if ((admins?.n ?? 0) <= 1) return apiError(c as C, 400, 'Keep at least one admin');
    }
    await c.env.DB.batch([
      c.env.DB.prepare('UPDATE users SET role = ? WHERE id = ?').bind(b.role, u.id),
      auditStmt(c.env, actorOf(c as C), null, null, 'member', u.email, 'change-role', '', { role: u.role }, { role: b.role }),
    ]);
    return c.json({ _id: u.id, email: u.email, role: b.role });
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
