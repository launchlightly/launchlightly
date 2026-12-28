import type { Hono } from 'hono';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import { hashPassword, hmac, newId, now, randomHex, timingSafeEqual } from '../crypto';
import { startSession } from './auth';
import type { AppEnv } from './util';

// Single sign-on with OpenID Connect (authorization code flow with PKCE). Works with any
// OIDC provider: Okta, Microsoft Entra ID, Google Workspace, Auth0, Keycloak, and others.
// Settings (Worker variables and secrets):
//   OIDC_ISSUER          the provider's issuer URL (its /.well-known/openid-configuration is read)
//   OIDC_CLIENT_ID       the app's client ID
//   OIDC_CLIENT_SECRET   the app's client secret (a secret)
//   OIDC_ALLOWED_DOMAINS optional comma-separated email domains allowed to sign in
//   OIDC_DEFAULT_ROLE    role for people signing in the first time: reader (default), writer, or none (then only existing members)
//   SSO_ONLY             "true" turns off password sign-in

const COOKIE = 'fw_oidc';
const b64url = (buf: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fromB64url = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)), (ch) => ch.charCodeAt(0));

export const ssoEnabled = (env: any) => !!(env.OIDC_ISSUER && env.OIDC_CLIENT_ID);
export const ssoOnly = (env: any) => ssoEnabled(env) && env.SSO_ONLY === 'true';

let discovery: { issuer: string; at: number; doc: any } | null = null;
async function discover(issuer: string) {
  if (discovery?.issuer === issuer && Date.now() - discovery.at < 3600_000) return discovery.doc;
  const res = await fetch(`${issuer.replace(/\/$/, '')}/.well-known/openid-configuration`);
  if (!res.ok) throw new Error(`OIDC discovery failed (${res.status})`);
  const doc = await res.json<any>();
  discovery = { issuer, at: Date.now(), doc };
  return doc;
}

async function signed(secret: string, value: object) {
  const json = b64url(new TextEncoder().encode(JSON.stringify(value)));
  return `${json}.${await hmac(secret || 'launchlightly-dev-secret', json)}`;
}

async function unsigned(secret: string, raw: string | undefined): Promise<any | null> {
  if (!raw) return null;
  const [json, sig] = raw.split('.');
  if (!json || !sig || !timingSafeEqual(await hmac(secret || 'launchlightly-dev-secret', json), sig)) return null;
  const v = JSON.parse(new TextDecoder().decode(fromB64url(json)));
  return v.exp > Date.now() ? v : null;
}

/** Verifies an ID token's signature against the provider's keys, and its standard claims. */
export async function verifyIdToken(token: string, jwksUri: string, issuer: string, audience: string, nonce: string) {
  const [h, p, s] = token.split('.');
  if (!h || !p || !s) throw new Error('Malformed ID token');
  const header = JSON.parse(new TextDecoder().decode(fromB64url(h)));
  const claims = JSON.parse(new TextDecoder().decode(fromB64url(p)));
  const jwks = await (await fetch(jwksUri)).json<any>();
  const jwk = (jwks.keys ?? []).find((k: any) => !header.kid || k.kid === header.kid);
  if (!jwk) throw new Error('No matching signing key');
  const alg = header.alg === 'ES256' ? { name: 'ECDSA', namedCurve: 'P-256' } : header.alg === 'RS256' ? { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' } : null;
  if (!alg) throw new Error(`Unsupported ID token algorithm ${header.alg}`);
  const key = await crypto.subtle.importKey('jwk', jwk, alg, false, ['verify']);
  const ok = await crypto.subtle.verify(header.alg === 'ES256' ? { name: 'ECDSA', hash: 'SHA-256' } : alg, key, fromB64url(s), new TextEncoder().encode(`${h}.${p}`));
  if (!ok) throw new Error('Bad ID token signature');
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (claims.iss !== issuer.replace(/\/$/, '') && claims.iss !== issuer) throw new Error('ID token issuer does not match');
  if (!aud.includes(audience)) throw new Error('ID token audience does not match');
  if (typeof claims.exp !== 'number' || claims.exp * 1000 < Date.now() - 60_000) throw new Error('ID token has expired');
  if (claims.nonce !== nonce) throw new Error('ID token nonce does not match');
  return claims;
}

export function registerSsoRoutes(app: Hono<AppEnv>) {
  app.get('/api/v2/auth/oidc/start', async (c) => {
    if (!ssoEnabled(c.env)) return c.text('Single sign-on is not set up on this server', 404);
    const doc = await discover(c.env.OIDC_ISSUER!);
    const state = randomHex(16), nonce = randomHex(16), verifier = b64url(crypto.getRandomValues(new Uint8Array(32)));
    const challenge = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
    const origin = new URL(c.req.url).origin;
    setCookie(c, COOKIE, await signed(c.env.SESSION_SECRET, { state, nonce, verifier, exp: Date.now() + 600_000 }), {
      httpOnly: true, sameSite: 'Lax', path: '/api/v2/auth/oidc', secure: origin.startsWith('https:'), maxAge: 600,
    });
    const u = new URL(doc.authorization_endpoint);
    for (const [k, v] of Object.entries({
      response_type: 'code', client_id: c.env.OIDC_CLIENT_ID!, redirect_uri: `${origin}/api/v2/auth/oidc/callback`, scope: 'openid email profile',
      state, nonce, code_challenge: challenge, code_challenge_method: 'S256',
    })) u.searchParams.set(k, v);
    return c.redirect(u.toString(), 302);
  });

  app.get('/api/v2/auth/oidc/callback', async (c) => {
    if (!ssoEnabled(c.env)) return c.text('Single sign-on is not set up on this server', 404);
    const fail = (msg: string) => c.redirect(`/#/sso-error/${encodeURIComponent(msg)}`, 302);
    const st = await unsigned(c.env.SESSION_SECRET, getCookie(c, COOKIE));
    deleteCookie(c, COOKIE, { path: '/api/v2/auth/oidc' });
    if (c.req.query('error')) return fail(c.req.query('error_description') ?? c.req.query('error')!);
    if (!st || st.state !== c.req.query('state')) return fail('The sign-in took too long or came from another browser. Try again.');
    try {
      const doc = await discover(c.env.OIDC_ISSUER!);
      const origin = new URL(c.req.url).origin;
      const res = await fetch(doc.token_endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body: new URLSearchParams({
          grant_type: 'authorization_code', code: c.req.query('code') ?? '', redirect_uri: `${origin}/api/v2/auth/oidc/callback`,
          client_id: c.env.OIDC_CLIENT_ID!, client_secret: c.env.OIDC_CLIENT_SECRET ?? '', code_verifier: st.verifier,
        }),
      });
      const tok = await res.json<any>();
      if (!res.ok || !tok.id_token) return fail(tok.error_description ?? 'The identity provider refused the sign-in');
      const claims = await verifyIdToken(tok.id_token, doc.jwks_uri, doc.issuer ?? c.env.OIDC_ISSUER!, c.env.OIDC_CLIENT_ID!, st.nonce);
      const email = String(claims.email ?? '').toLowerCase();
      if (!email || claims.email_verified === false) return fail('Your identity provider did not share a verified email address');
      const domains = (c.env.OIDC_ALLOWED_DOMAINS ?? '').split(',').map((d: string) => d.trim().toLowerCase()).filter(Boolean);
      if (domains.length && !domains.includes(email.split('@')[1])) return fail('Your email domain is not allowed on this server');
      const subject = `${claims.iss}|${claims.sub}`;
      let user = await c.env.DB.prepare('SELECT id, sso_subject FROM users WHERE sso_subject = ? OR email = ?').bind(subject, email).first<any>();
      if (user && user.sso_subject && user.sso_subject !== subject) return fail('This email is linked to another single sign-on account');
      if (!user) {
        const role = (c.env.OIDC_DEFAULT_ROLE ?? 'reader').toLowerCase();
        if (role === 'none') return fail('Ask an admin to add you as a member first');
        const id = newId();
        await c.env.DB.prepare('INSERT INTO users (id, email, name, password_hash, role, created_at, sso_subject) VALUES (?, ?, ?, ?, ?, ?, ?)')
          .bind(id, email, String(claims.name ?? email), await hashPassword(randomHex(32)), role === 'writer' ? 'writer' : 'reader', now(), subject).run();
        user = { id };
      } else if (!user.sso_subject) {
        await c.env.DB.prepare('UPDATE users SET sso_subject = ? WHERE id = ?').bind(subject, user.id).run();
      }
      await startSession(c, user.id);
      return c.redirect('/', 302);
    } catch (e: any) {
      console.error('OIDC sign-in failed', e);
      return fail(e.message ?? 'Sign-in failed');
    }
  });
}
