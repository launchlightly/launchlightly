import type { Context } from 'hono';
import type { Actor, Env } from '../env';
import { now } from '../crypto';
import { evaluate, ResPart, Statement } from './policy';

export type Role = 'admin' | 'writer' | 'reader';
export interface SessionUser { id: string; email: string; name: string; role: Role; via: 'session' | 'token'; policies: Statement[] }
export type AppEnv = { Bindings: Env; Variables: { user: SessionUser } };
export type C = Context<AppEnv>;

export const KEY_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;

export function apiError(c: C, status: number, message: string) {
  return c.json({ code: status === 400 ? 'invalid_request' : status === 401 ? 'unauthorized' : status === 403 ? 'forbidden' : status === 404 ? 'not_found' : status === 409 ? 'conflict' : 'error', message }, status as any);
}

export function actorOf(c: C): Actor {
  const u = c.get('user');
  return { id: u.id, name: u.name || u.email };
}

const RANK: Record<Role, number> = { reader: 0, writer: 1, admin: 2 };
export function allowed(c: C, need: Role): boolean {
  return RANK[c.get('user').role] >= RANK[need];
}

/**
 * May the caller take these actions on this resource? Admins always may. A deny in one
 * of the caller's custom roles (directly or through a team) wins; otherwise the built-in
 * role (at least `need`) or an allow in a custom role is enough.
 */
export function authorize(c: C, need: Role, actions: string[], res: ResPart[]): boolean {
  const u = c.get('user');
  if (u.role === 'admin') return true;
  const verdict = u.policies?.length && actions.length ? evaluate(u.policies, actions, res) : 'none';
  if (verdict === 'deny') return false;
  if (RANK[u.role] >= RANK[need]) return true;
  return verdict === 'allow';
}

export async function body<T = any>(c: C): Promise<T | null> {
  try { return await c.req.json<T>(); } catch { return null; }
}

export function auditStmt(env: Env, actor: Actor, projectId: string | null, envId: string | null, kind: string, key: string,
  action: string, comment: string, before: unknown, after: unknown) {
  return env.DB.prepare(
    `INSERT INTO audit_log (at, actor_id, actor_name, project_id, env_id, resource_kind, resource_key, action, comment, before, after)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(now(), actor.id, actor.name, projectId, envId, kind, key, action, comment ?? '',
    before === undefined ? null : JSON.stringify(before), after === undefined ? null : JSON.stringify(after));
}

export async function projectByKey(env: Env, key: string) {
  return env.DB.prepare('SELECT * FROM projects WHERE key = ?').bind(key).first<any>();
}

export async function envByKey(env: Env, projectId: string, key: string) {
  return env.DB.prepare('SELECT * FROM environments WHERE project_id = ? AND key = ?').bind(projectId, key).first<any>();
}
