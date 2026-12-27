import type { Env } from '../env';
import { sha256 } from '../crypto';

// Maps SDK keys, mobile keys and client-side IDs to environments. D1 is the source of
// truth; KV caches each lookup, and each isolate keeps a short in-memory cache so busy
// streams and event posts don't read KV every time.

export interface KeyInfo { envId: string; kind: 'sdk' | 'mobile' | 'client'; expiresAt: number | null }

const memo = new Map<string, { info: KeyInfo | null; until: number }>();
const MEMO_MS = 60_000;

async function cached(env: Env, cacheKey: string, load: () => Promise<KeyInfo | null>): Promise<KeyInfo | null> {
  const hit = memo.get(cacheKey);
  if (hit && hit.until > Date.now()) return hit.info;
  let info = await env.FLAGS_KV.get<KeyInfo>(cacheKey, 'json');
  if (!info) {
    info = await load();
    if (info) await env.FLAGS_KV.put(cacheKey, JSON.stringify(info), { expirationTtl: 3600 });
  }
  memo.set(cacheKey, { info, until: Date.now() + (info ? MEMO_MS : 5_000) });
  return info;
}

export function forgetKey(cacheKey: string): void {
  memo.delete(cacheKey);
}

export async function lookupSecretKey(env: Env, raw: string | null, kind: 'sdk' | 'mobile'): Promise<KeyInfo | null> {
  const key = (raw ?? '').trim().replace(/^api_key\s+/i, '');
  if (!key) return null;
  const hash = await sha256(key);
  const info = await cached(env, `key:${hash}`, async () => {
    const row = await env.DB.prepare('SELECT env_id, kind, expires_at FROM sdk_keys WHERE hash = ?').bind(hash).first<any>();
    return row ? { envId: row.env_id, kind: row.kind, expiresAt: row.expires_at } : null;
  });
  if (!info || info.kind !== kind) return null;
  if (info.expiresAt && info.expiresAt < Date.now()) return null;
  return info;
}

export async function lookupClientSideId(env: Env, id: string): Promise<KeyInfo | null> {
  if (!/^[a-f0-9]{24}$/i.test(id)) return null;
  return cached(env, `cid:${id}`, async () => {
    const row = await env.DB.prepare('SELECT id FROM environments WHERE client_side_id = ?').bind(id).first<any>();
    return row ? { envId: row.id, kind: 'client', expiresAt: null } : null;
  });
}

export async function invalidateKeyHash(env: Env, hash: string): Promise<void> {
  forgetKey(`key:${hash}`);
  await env.FLAGS_KV.delete(`key:${hash}`);
}
