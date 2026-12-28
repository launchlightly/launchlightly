import type { Hono } from 'hono';
import { newId, now } from '../crypto';
import { segmentRefs, type FlagEnvConfig, type FlagKind, type SegmentConfig } from '../compile';
import { hubFor } from '../sdk/stream';
import { createEnvironment, envJson } from './projects';
import { actorOf, allowed, apiError, AppEnv, auditStmt, body, C, KEY_RE, projectByKey } from './util';

// Copies one project from LaunchDarkly into LaunchLightly through LaunchDarkly's public REST API,
// using an access token the admin supplies. The token is used for these reads only and is
// never stored. Big (synced or unbounded) segments are created empty and reported, since
// LaunchDarkly's API does not list their members.

const LD_API_VERSION = '20240415';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function ldGet(host: string, token: string, path: string): Promise<any> {
  let res: Response;
  for (let attempt = 0; ; attempt++) {
    res = await fetch(`${host}${path}`, { headers: { Authorization: token, 'LD-API-Version': LD_API_VERSION, Accept: 'application/json' } });
    if (res.status !== 429 || attempt >= 5) break;
    const retryAfter = Number(res.headers.get('Retry-After')) * 1000;
    const reset = Number(res.headers.get('X-Ratelimit-Reset')) - Date.now();
    await sleep(Math.min(Math.max(retryAfter || reset || 1000, 100), 15_000));
  }
  if (res.status === 401 || res.status === 403) throw new Error('LaunchDarkly refused the access token (it needs reader access to the project)');
  if (res.status === 404) throw new Error(`LaunchDarkly has no such resource: ${path.split('?')[0]}`);
  if (!res.ok) throw new Error(`LaunchDarkly answered ${res.status} for ${path.split('?')[0]}`);
  return res.json();
}

async function ldAll(host: string, token: string, path: string): Promise<any[]> {
  const out: any[] = [];
  while (out.length < 100_000) {
    const sep = path.includes('?') ? '&' : '?';
    const page = await ldGet(host, token, `${path}${sep}limit=50&offset=${out.length}`);
    const items = page.items ?? [];
    out.push(...items);
    // LaunchDarkly may cap a page below the limit asked for, so go by the total when given.
    const more = page.totalCount !== undefined ? out.length < page.totalCount : items.length === 50;
    if (!items.length || !more) break;
  }
  return out;
}

/** The environment's data as LaunchDarkly sends it to server SDKs. Unlike the REST API, it includes segment salts. */
async function ldSdkData(host: string, sdkKey: string): Promise<{ segments?: Record<string, { salt?: string }> }> {
  const res = await fetch(`${host}/sdk/latest-all`, { headers: { Authorization: sdkKey } });
  if (!res.ok) throw new Error(`LaunchDarkly answered ${res.status} to the SDK key`);
  return res.json();
}

/** Orders segments so that each comes after the segments its rules refer to. */
function bySegmentDependency(segs: any[]): any[] {
  const byKey = new Map(segs.map((s) => [s.key, s]));
  const done = new Set<string>();
  const out: any[] = [];
  const visit = (s: any) => {
    if (done.has(s.key)) return;
    done.add(s.key);
    for (const ref of segmentRefs((s.rules ?? []).map((r: any) => ({ clauses: clauses(r.clauses) })))) {
      const next = byKey.get(ref);
      if (next) visit(next);
    }
    out.push(s);
  };
  segs.forEach(visit);
  return out;
}

function kindOf(flag: any): FlagKind {
  const values = (flag.variations ?? []).map((v: any) => v.value);
  if (flag.kind === 'boolean' || (values.length === 2 && values[0] === true && values[1] === false)) return 'boolean';
  if (values.every((v: unknown) => typeof v === 'string')) return 'string';
  if (values.every((v: unknown) => typeof v === 'number')) return 'number';
  return 'json';
}

const serve = (s: any) => (s?.rollout
  ? { rollout: { variations: (s.rollout.variations ?? []).map((v: any) => ({ variation: v.variation, weight: v.weight })), bucketBy: s.rollout.bucketBy ?? 'key', ...(s.rollout.contextKind ? { contextKind: s.rollout.contextKind } : {}), ...(s.rollout.seed !== undefined ? { seed: s.rollout.seed } : {}) } }
  : { variation: s?.variation ?? 0 });

const clauses = (cs: any[]) => (cs ?? []).map((c) => ({ contextKind: c.contextKind ?? 'user', attribute: c.attribute, op: c.op, values: c.values ?? [], negate: !!c.negate }));

function envConfig(e: any): FlagEnvConfig {
  const targets = [
    ...(e.targets ?? []).filter((t: any) => t.values?.length).map((t: any) => ({ contextKind: t.contextKind ?? 'user', values: t.values, variation: t.variation })),
    ...(e.contextTargets ?? []).filter((t: any) => t.values?.length && t.contextKind !== 'user').map((t: any) => ({ contextKind: t.contextKind, values: t.values, variation: t.variation })),
  ];
  return {
    on: !!e.on,
    prerequisites: (e.prerequisites ?? []).map((p: any) => ({ key: p.key, variation: p.variation })),
    targets,
    rules: (e.rules ?? []).map((r: any) => ({ id: r._id ?? r.id ?? crypto.randomUUID(), description: r.description, clauses: clauses(r.clauses), ...serve(r), trackEvents: !!r.trackEvents })),
    fallthrough: serve(e.fallthrough),
    offVariation: e.offVariation ?? null,
    trackEvents: !!e.trackEvents,
    trackEventsFallthrough: !!e.trackEventsFallthrough,
    ...(e.salt ? { salt: String(e.salt) } : {}),
  };
}

export function registerImportRoutes(app: Hono<AppEnv>) {
  app.post('/api/v2/import/launchdarkly', async (c) => {
    if (!allowed(c as C, 'admin')) return apiError(c as C, 403, 'Only admins can import');
    const b = await body<{ accessToken: string; projectKey: string; newProjectKey?: string; apiHost?: string; sdkKeys?: Record<string, string>; sdkHost?: string }>(c as C);
    if (!b?.accessToken || !b.projectKey) return apiError(c as C, 400, 'Send { accessToken, projectKey }');
    const host = (b.apiHost ?? 'https://app.launchdarkly.com').replace(/\/+$/, '');
    const sdkHost = (b.sdkHost ?? 'https://sdk.launchdarkly.com').replace(/\/+$/, '');
    for (const [name, url] of [['apiHost', host], ['sdkHost', sdkHost]]) {
      if (!/^https:\/\//.test(url) && !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(url)) return apiError(c as C, 400, `${name} must be an https URL`);
    }
    const key = b.newProjectKey || b.projectKey;
    if (!KEY_RE.test(key)) return apiError(c as C, 400, 'Invalid project key');
    if (await projectByKey(c.env, key)) return apiError(c as C, 409, `A project with key ${key} already exists here; pass newProjectKey`);

    const warnings: string[] = [];
    // Everything is read before anything is written, so a failed read leaves no half-imported project.
    let ldProject: any, ldEnvs: any[];
    const ldFlags = new Map<string, any>();
    const ldSegments = new Map<string, any[]>();
    const segmentSalts = new Map<string, Record<string, { salt?: string }>>();
    const project = encodeURIComponent(b.projectKey);
    try {
      ldProject = await ldGet(host, b.accessToken, `/api/v2/projects/${project}`);
      ldEnvs = await ldAll(host, b.accessToken, `/api/v2/projects/${project}/environments`);
      for (const env of ldEnvs) {
        const k = encodeURIComponent(env.key);
        // LaunchDarkly only returns an environment's targeting when the request names it.
        for (const f of await ldAll(host, b.accessToken, `/api/v2/flags/${project}?env=${k}&summary=0&expand=migrationSettings`)) {
          if (!f.environments?.[env.key]) throw new Error(`LaunchDarkly sent flag ${f.key} without its ${env.key} targeting`);
          const seen = ldFlags.get(f.key);
          if (seen) seen.environments[env.key] = f.environments[env.key];
          else ldFlags.set(f.key, { ...f, environments: { [env.key]: f.environments[env.key] } });
        }
        ldSegments.set(env.key, await ldAll(host, b.accessToken, `/api/v2/segments/${project}/${k}`));
        const sdkKey = b.sdkKeys?.[env.key];
        if (sdkKey) segmentSalts.set(env.key, (await ldSdkData(sdkHost, sdkKey)).segments ?? {});
      }
    } catch (e: any) {
      return apiError(c as C, 400, e.message);
    }
    if (!ldEnvs.length) return apiError(c as C, 400, 'The LaunchDarkly project has no environments');
    for (const k of Object.keys(b.sdkKeys ?? {})) if (!ldEnvs.some((e) => e.key === k)) warnings.push(`SDK key given for ${k}, which is not an environment of this project`);

    const projectId = newId();
    await c.env.DB.prepare('INSERT INTO projects (id, key, name, created_at) VALUES (?, ?, ?, ?)').bind(projectId, key, ldProject.name ?? key, now()).run();
    const envs: { key: string; id: string; row: any; sdkKey: string }[] = [];
    for (const [i, le] of ldEnvs.entries()) {
      if (!KEY_RE.test(le.key)) { warnings.push(`Skipped environment ${le.key}: key not allowed`); continue; }
      const { row, sdkKey } = await createEnvironment(c.env, projectId, le.key, le.name ?? le.key, le.color ? `#${String(le.color).replace('#', '')}` : '#6366f1', i);
      envs.push({ key: le.key, id: row.id, row, sdkKey });
    }

    // Segments first, so flag rules that reference them are valid.
    let segmentCount = 0;
    for (const e of envs) {
      for (const s of bySegmentDependency(ldSegments.get(e.key) ?? [])) {
        const big = !!(s.unbounded || s.external);
        if (big) warnings.push(`Big segment ${s.key} in ${e.key}: created empty. LaunchDarkly's API does not list big segment members, so upload them from a file or your sync job.`);
        const config: SegmentConfig = {
          included: s.included ?? [], excluded: s.excluded ?? [],
          includedContexts: s.includedContexts ?? [], excludedContexts: s.excludedContexts ?? [],
          rules: (s.rules ?? []).map((r: any) => ({ id: r._id ?? crypto.randomUUID(), clauses: clauses(r.clauses),
            ...(r.weight !== undefined && r.weight !== null ? { weight: r.weight, bucketBy: r.bucketBy ?? 'key', rolloutContextKind: r.rolloutContextKind ?? 'user' } : {}) })),
        };
        const salt = segmentSalts.get(e.key)?.[s.key]?.salt;
        if (!salt && config.rules.some((r) => r.weight !== undefined)) {
          warnings.push(`Segment ${s.key} in ${e.key} has a percentage rule. Without that environment's LaunchDarkly SDK key its salt can't be read, so different contexts will match.`);
        }
        const res = await hubFor(c.env, e.id).upsertSegment(e.id, s.key, { name: s.name ?? s.key, description: s.description ?? '', config, unbounded: big, unboundedContextKind: s.unboundedContextKind ?? 'user', salt },
          null, actorOf(c as C), 'Imported from LaunchDarkly');
        if (res.ok) segmentCount++; else warnings.push(`Segment ${s.key} in ${e.key}: ${(res as any).error}`);
      }
    }

    // Flags: written straight to D1, then each environment's hub reloads once.
    const t = now();
    const stmts: D1PreparedStatement[] = [];
    let flagCount = 0;
    for (const f of ldFlags.values()) {
      if (!KEY_RE.test(f.key)) { warnings.push(`Skipped flag ${f.key}: key not allowed`); continue; }
      const kind = kindOf(f);
      const flagId = newId();
      const variations = (f.variations ?? []).map((v: any) => ({ value: v.value, ...(v.name ? { name: v.name } : {}), ...(v.description ? { description: v.description } : {}) }));
      let migration: string | null = null;
      if ((f.purpose ?? f._purpose) === 'migration' || f.migrationSettings) {
        const ratios = envs.map((e) => ({ env: e.key, ratio: f.environments[e.key].migrationSettings?.checkRatio })).filter((x) => typeof x.ratio === 'number');
        const chosen = ratios.find((x) => x.env === 'production') ?? ratios[0];
        if (ratios.some((x) => x.ratio !== chosen.ratio)) warnings.push(`Migration flag ${f.key} has different check ratios per environment; ${chosen.env}'s (${chosen.ratio}) is used everywhere`);
        migration = JSON.stringify({
          contextKind: f.migrationSettings?.contextKind ?? 'user', stageCount: f.migrationSettings?.stageCount ?? variations.length,
          ...(chosen ? { checkRatio: chosen.ratio } : {}),
        });
      }
      const cs = f.clientSideAvailability ?? { usingEnvironmentId: !!f.includeInSnippet, usingMobileKey: true };
      stmts.push(c.env.DB.prepare(`INSERT INTO flags (id, project_id, key, name, description, kind, variations, tags, temporary, client_side, salt, archived, created_at, updated_at, migration_settings)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(flagId, projectId, f.key, f.name ?? f.key, f.description ?? '', kind, JSON.stringify(variations),
        JSON.stringify(f.tags ?? []), f.temporary === false ? 0 : 1, JSON.stringify({ usingEnvironmentId: !!cs.usingEnvironmentId, usingMobileKey: !!cs.usingMobileKey }),
        crypto.randomUUID().replace(/-/g, ''), f.archived ? 1 : 0, t, t, migration));
      for (const e of envs) {
        const cfg = envConfig(f.environments[e.key]);
        stmts.push(c.env.DB.prepare('INSERT INTO flag_envs (flag_id, env_id, config, version, updated_at) VALUES (?, ?, ?, 1, ?)').bind(flagId, e.id, JSON.stringify(cfg), t));
      }
      flagCount++;
    }
    for (let i = 0; i < stmts.length; i += 50) await c.env.DB.batch(stmts.slice(i, i + 50));
    for (const e of envs) {
      await c.env.DB.prepare('UPDATE environments SET version = version + 1 WHERE id = ?').bind(e.id).run();
      await hubFor(c.env, e.id).reload(e.id);
    }
    await auditStmt(c.env, actorOf(c as C), projectId, null, 'project', key, 'import', `Imported from LaunchDarkly project ${b.projectKey}`, undefined,
      { flags: flagCount, segments: segmentCount, environments: envs.map((e) => e.key) }).run();

    return c.json({
      project: { key, name: ldProject.name ?? key, environments: envs.map((e) => envJson(e.row)) },
      sdkKeys: Object.fromEntries(envs.map((e) => [e.key, e.sdkKey])),
      flags: flagCount, segments: segmentCount, warnings,
    }, 201);
  });
}
