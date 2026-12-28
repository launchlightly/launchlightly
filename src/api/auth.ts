import type { Hono, MiddlewareHandler } from 'hono';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import { hashPassword, hmac, newId, now, randomHex, sha256, timingSafeEqual, verifyPassword } from '../crypto';
import { apiError, AppEnv, body, SessionUser } from './util';
import { ssoEnabled, ssoOnly } from './sso';

const COOKIE = 'fw_session';
const SESSION_DAYS = 30;

async function sessionHash(secret: string, value: string) {
  return hmac(secret || 'launchlightly-dev-secret', value);
}

export async function startSession(c: any, userId: string) {
  const value = randomHex(32);
  const expires = now() + SESSION_DAYS * 86400_000;
  await c.env.DB.prepare('INSERT INTO sessions (id_hash, user_id, expires_at) VALUES (?, ?, ?)')
    .bind(await sessionHash(c.env.SESSION_SECRET, value), userId, expires).run();
  setCookie(c, COOKIE, value, {
    httpOnly: true, sameSite: 'Lax', path: '/', secure: new URL(c.req.url).protocol === 'https:',
    maxAge: SESSION_DAYS * 86400,
  });
}

const RANK = { reader: 0, writer: 1, admin: 2 } as const;

/** Policy statements from the member's custom roles and their teams' roles. */
export async function policiesFor(env: any, userId: string, roles: string): Promise<any[]> {
  const rows = await env.DB.prepare(`SELECT policy FROM custom_roles WHERE key IN (SELECT value FROM json_each(?))
    OR key IN (SELECT j.value FROM teams t JOIN team_members tm ON tm.team_id = t.id, json_each(t.custom_roles) j WHERE tm.user_id = ?)`)
    .bind(roles || '[]', userId).all();
  return rows.results.flatMap((r: any) => JSON.parse(r.policy));
}

/** Resolves the caller from an API access token (Authorization header) or the session cookie. */
export async function resolveUser(c: any): Promise<SessionUser | null> {
  const auth = (c.req.header('Authorization') ?? '').replace(/^Bearer\s+/i, '').trim();
  if (auth.startsWith('api-')) {
    const row = await c.env.DB.prepare(
      `SELECT t.id AS token_id, t.role AS token_role, u.id, u.email, u.name, u.role, u.custom_roles FROM api_tokens t JOIN users u ON u.id = t.user_id WHERE t.hash = ?`,
    ).bind(await sha256(auth)).first();
    if (!row) return null;
    c.executionCtx?.waitUntil?.(c.env.DB.prepare('UPDATE api_tokens SET last_used = ? WHERE id = ?').bind(now(), row.token_id).run());
    // A token never has more access than the person who owns it has today.
    const role = RANK[row.token_role as keyof typeof RANK] <= RANK[row.role as keyof typeof RANK] ? row.token_role : row.role;
    return { id: row.id, email: row.email, name: `${row.name} (API token)`, role, via: 'token', policies: await policiesFor(c.env, row.id, row.custom_roles) };
  }
  const value = getCookie(c, COOKIE);
  if (!value) return null;
  const row = await c.env.DB.prepare(
    `SELECT u.id, u.email, u.name, u.role, u.custom_roles, s.expires_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id_hash = ?`,
  ).bind(await sessionHash(c.env.SESSION_SECRET, value)).first();
  if (!row || row.expires_at < now()) return null;
  c.executionCtx?.waitUntil?.(c.env.DB.prepare('UPDATE users SET last_seen = ? WHERE id = ? AND (last_seen IS NULL OR last_seen < ?)').bind(now(), row.id, now() - 600_000).run());
  return { id: row.id, email: row.email, name: row.name, role: row.role, via: 'session', policies: await policiesFor(c.env, row.id, row.custom_roles) };
}

/** Requires a signed-in user. For cookie sessions, writes must be JSON from our own origin. */
export const requireUser: MiddlewareHandler<AppEnv> = async (c, next) => {
  const user = await resolveUser(c);
  if (!user) return apiError(c as any, 401, 'Sign in required');
  if (user.via === 'session' && c.req.method !== 'GET' && c.req.method !== 'HEAD') {
    const origin = c.req.header('Origin');
    if (origin && origin !== new URL(c.req.url).origin) return apiError(c as any, 403, 'Cross-site request blocked');
    const ct = c.req.header('Content-Type') ?? '';
    if (c.req.method !== 'DELETE' && !ct.includes('application/json')) return apiError(c as any, 400, 'Send JSON');
  }
  c.set('user', user);
  await next();
};

function validPassword(p: unknown): p is string {
  return typeof p === 'string' && p.length >= 10;
}

export function registerAuthRoutes(app: Hono<AppEnv>) {
  app.get('/api/v2/auth/state', async (c) => {
    const count = await c.env.DB.prepare('SELECT COUNT(*) AS n FROM users').first<{ n: number }>();
    const user = await resolveUser(c);
    return c.json({ setupRequired: (count?.n ?? 0) === 0, user: user && { id: user.id, email: user.email, name: user.name, role: user.role },
      sso: { enabled: ssoEnabled(c.env), only: ssoOnly(c.env) } });
  });

  // First run only: the bootstrap token (a Worker secret) proves the person deployed it.
  app.post('/api/v2/auth/setup', async (c) => {
    const b = await body<{ token: string; email: string; name: string; password: string }>(c as any);
    if (!b) return apiError(c as any, 400, 'Send JSON');
    const count = await c.env.DB.prepare('SELECT COUNT(*) AS n FROM users').first<{ n: number }>();
    if ((count?.n ?? 0) > 0) return apiError(c as any, 409, 'Setup is already done. Sign in instead.');
    if (!c.env.ADMIN_BOOTSTRAP_TOKEN) return apiError(c as any, 400, 'ADMIN_BOOTSTRAP_TOKEN is not set on this Worker');
    if (!b.token || !timingSafeEqual(b.token, c.env.ADMIN_BOOTSTRAP_TOKEN)) return apiError(c as any, 403, 'Wrong setup token');
    if (!b.email?.includes('@')) return apiError(c as any, 400, 'Enter a valid email');
    if (!validPassword(b.password)) return apiError(c as any, 400, 'Use a password of at least 10 characters');
    const id = newId();
    await c.env.DB.prepare('INSERT INTO users (id, email, name, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(id, b.email.toLowerCase().trim(), (b.name || b.email).trim(), await hashPassword(b.password), 'admin', now()).run();
    await startSession(c, id);
    return c.json({ ok: true });
  });

  app.post('/api/v2/auth/login', async (c) => {
    if (ssoOnly(c.env)) return apiError(c as any, 403, 'This server uses single sign-on. Sign in with SSO.');
    const b = await body<{ email: string; password: string }>(c as any);
    if (!b?.email || !b.password) return apiError(c as any, 400, 'Enter your email and password');
    const user = await c.env.DB.prepare('SELECT id, password_hash FROM users WHERE email = ?').bind(b.email.toLowerCase().trim()).first<any>();
    // Same work whether or not the user exists, so timing doesn't reveal accounts.
    const ok = user ? await verifyPassword(b.password, user.password_hash) : (await hashPassword(b.password), false);
    if (!ok) return apiError(c as any, 401, 'Email or password is wrong');
    await c.env.DB.prepare('DELETE FROM sessions WHERE user_id = ? AND expires_at < ?').bind(user.id, now()).run();
    await startSession(c, user.id);
    return c.json({ ok: true });
  });

  app.post('/api/v2/auth/logout', async (c) => {
    const value = getCookie(c, COOKIE);
    if (value) await c.env.DB.prepare('DELETE FROM sessions WHERE id_hash = ?').bind(await sessionHash(c.env.SESSION_SECRET, value)).run();
    deleteCookie(c, COOKIE, { path: '/' });
    return c.json({ ok: true });
  });

  app.post('/api/v2/auth/password', requireUser, async (c) => {
    const b = await body<{ current: string; next: string }>(c as any);
    const row = await c.env.DB.prepare('SELECT password_hash FROM users WHERE id = ?').bind(c.get('user').id).first<any>();
    if (!b || !row || !(await verifyPassword(b.current ?? '', row.password_hash))) return apiError(c as any, 403, 'Current password is wrong');
    if (!validPassword(b.next)) return apiError(c as any, 400, 'Use a password of at least 10 characters');
    await c.env.DB.batch([
      c.env.DB.prepare('UPDATE users SET password_hash = ? WHERE id = ?').bind(await hashPassword(b.next), c.get('user').id),
      c.env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(c.get('user').id),
    ]);
    await startSession(c, c.get('user').id);
    return c.json({ ok: true });
  });
}
