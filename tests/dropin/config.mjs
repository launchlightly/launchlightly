// Everything that differs between LaunchDarkly and LaunchLightly is in one .env file.
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const here = (name) => fileURLToPath(new URL(name, import.meta.url));

export function readEnvFile(target) {
  const file = here(`.env.${target}`);
  if (!existsSync(file)) throw new Error(`Missing ${file} (see .env.${target}.example)`);
  const out = {};
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const m = /^\s*([A-Z_]+)\s*=\s*([^#]*?)\s*(?:#.*)?$/.exec(line);
    if (m && m[2]) out[m[1]] = m[2];
  }
  return out;
}

export function loadConfig(target) {
  const c = readEnvFile(target);
  for (const k of ['API_TOKEN', 'PROJECT_KEY', 'ENV_KEY']) if (!c[k]) throw new Error(`Set ${k} in .env.${target}`);
  c.API_URL ??= 'https://app.launchdarkly.com';
  return c;
}

/** LaunchDarkly's REST API, which LaunchLightly serves too. */
export function rest(c) {
  return async (path, { method = 'GET', body, type = 'application/json', ok = [] } = {}) => {
    for (let attempt = 0; ; attempt++) {
      const res = await fetch(`${c.API_URL}/api/v2${path}`, {
        method, headers: { Authorization: c.API_TOKEN, 'LD-API-Version': '20240415', ...(body ? { 'Content-Type': type } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
      if (res.status === 429 && attempt < 6) { await new Promise((r) => setTimeout(r, Number(res.headers.get('Retry-After') ?? 2) * 1000)); continue; }
      const text = await res.text();
      const data = text ? JSON.parse(text) : null;
      if (!res.ok && !ok.includes(res.status)) throw new Error(`${method} ${path}: ${res.status} ${data?.message ?? text.slice(0, 200)}`);
      return { status: res.status, data };
    }
  };
}

export const SEMANTIC = 'application/json; domain-model=launchdarkly.semanticpatch';
