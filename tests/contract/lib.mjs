// Shared helpers for the contract tests added in later phases. Each test creates its own
// project through the API, so tests can run in any order without disturbing each other.
import { readFileSync } from 'node:fs';

export const S = JSON.parse(readFileSync(new URL('./.state.json', import.meta.url), 'utf8'));
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const quiet = { error: () => {}, warn: () => {}, info: () => {}, debug: () => {} };

export function checker(title) {
  const results = [];
  const check = (name, ok, detail = '') => {
    results.push(!!ok);
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
    if (!ok && process.env.GITHUB_ACTIONS) console.log(`::error title=${title}: ${name}::${String(detail).replace(/\n/g, ' ').slice(0, 300)}`);
  };
  const done = () => {
    const passed = results.filter(Boolean).length;
    console.log(`\n${title}: ${passed}/${results.length} passed`);
    process.exit(passed === results.length ? 0 : 1);
  };
  return { check, done };
}

/** Calls the REST API as the contract-test owner (session cookie) or with an API token. */
export async function call(path, { method, body, auth, type = 'application/json', raw } = {}) {
  const headers = { ...(auth ? { Authorization: auth } : { Cookie: S.cookie }) };
  if (body !== undefined && !raw) headers['Content-Type'] = type;
  const res = await fetch(`${S.base}/api/v2${path}`, {
    method: method ?? (body !== undefined ? 'POST' : 'GET'), headers,
    body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: res.status, data, headers: res.headers };
}

/** Like call() but throws unless the response is 2xx. */
export async function api(path, body, method) {
  const r = await call(path, { method, body });
  if (r.status >= 300) throw new Error(`${method ?? (body ? 'POST' : 'GET')} ${path}: ${r.status} ${JSON.stringify(r.data)}`);
  return r.data;
}

/** Creates a fresh project; returns its key and the Test environment's keys. */
export async function newProject(prefix) {
  const key = `${prefix}-${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;
  const created = await api('/projects', { key, name: `${prefix} contract test` });
  const env = created.environments.find((e) => e.key === 'test');
  return { project: key, env: 'test', sdkKey: created.sdkKeys.test, mobileKey: env.mobileKey, clientSideId: env.clientSideId };
}

export const flagOn = (P, E, flag, config) => api(`/flags/${P}/${flag}/environments/${E}`, { config }, 'PUT');
export const baseConfig = (extra = {}) => ({ on: true, prerequisites: [], targets: [], rules: [], offVariation: 1, fallthrough: { variation: 0 }, ...extra });
