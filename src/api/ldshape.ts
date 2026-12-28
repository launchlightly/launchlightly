// LaunchDarkly's REST API representations (as its OpenAPI spec and api-client-go define
// them), so tools written against LaunchDarkly (Terraform, the CLI, code references,
// scripts) read LaunchLightly's responses. The dashboard asks for LaunchLightly's own, simpler
// shapes with the header `X-LaunchLightly-Shape: internal`.

import type { FlagEnvConfig, Rule, Serve, Target } from '../compile';

export const wantsInternal = (c: any) => (c.req.header('X-LaunchLightly-Shape') ?? '') === 'internal';

const link = (href: string) => ({ href, type: 'application/json' });
export const hexColor = (c: string) => (c ?? '').replace(/^#/, '').toLowerCase() || '3b82f6';
export const storeColor = (c: unknown) => {
  const s = String(c ?? '').replace(/^#/, '');
  return /^[0-9a-fA-F]{6}$/.test(s) ? `#${s.toLowerCase()}` : null;
};
export const variationId = (flagId: string, i: number) => `${flagId}-v${i}`;

// ---- flags ----

function ldServe(s: Serve) {
  if (s?.rollout) {
    const r = s.rollout as any;
    return { rollout: {
      variations: r.variations.map((v: any) => ({ variation: v.variation, weight: v.weight, _untracked: !!v.untracked })),
      ...(r.bucketBy ? { bucketBy: r.bucketBy } : {}), contextKind: r.contextKind ?? 'user', ...(r.seed !== undefined ? { seed: r.seed } : {}), ...(r.kind ? { kind: r.kind } : {}),
    } };
  }
  return { variation: s?.variation ?? 0 };
}

export function ldEnvConfig(cfg: FlagEnvConfig, meta: { version: number; updatedAt: number; salt: string; envName: string; site: string; archived: boolean }) {
  const userTargets = (cfg.targets ?? []).filter((t) => t.contextKind === 'user');
  const other = (cfg.targets ?? []).filter((t) => t.contextKind !== 'user');
  return {
    on: !!cfg.on,
    archived: meta.archived,
    salt: cfg.salt ?? meta.salt,
    sel: '',
    lastModified: meta.updatedAt,
    version: meta.version,
    targets: userTargets.map((t) => ({ values: t.values, variation: t.variation, contextKind: 'user' })),
    contextTargets: other.length ? (cfg.targets ?? []).map((t) => ({ values: t.contextKind === 'user' ? [] : t.values, variation: t.variation, contextKind: t.contextKind })) : [],
    rules: (cfg.rules ?? []).map((r) => ({
      _id: r.id, id: r.id, ...ldServe(r), description: r.description ?? '', trackEvents: !!r.trackEvents,
      clauses: r.clauses.map((cl, i) => ({ _id: `${r.id}-c${i}`, contextKind: cl.contextKind ?? 'user', attribute: cl.attribute, op: cl.op, values: cl.values, negate: !!cl.negate })),
    })),
    fallthrough: ldServe(cfg.fallthrough),
    offVariation: cfg.offVariation ?? undefined,
    prerequisites: cfg.prerequisites ?? [],
    _site: { href: meta.site, type: 'text/html' },
    _environmentName: meta.envName,
    trackEvents: !!cfg.trackEvents,
    trackEventsFallthrough: !!cfg.trackEventsFallthrough,
  };
}

/** Reads a LaunchDarkly-shaped environment config (or LaunchLightly's own) into LaunchLightly's. */
export function fromLdEnvConfig(ld: any): FlagEnvConfig {
  const userTargets: Target[] = (ld.targets ?? []).filter((t: any) => (t.contextKind ?? 'user') === 'user')
    .map((t: any) => ({ contextKind: 'user', values: (t.values ?? []).map(String), variation: t.variation }));
  const targets: Target[] = [];
  const placed = new Set<Target>();
  for (const t of ld.contextTargets ?? []) {
    const kind = t.contextKind ?? 'user';
    if (kind === 'user' && !(t.values ?? []).length) {
      const u = userTargets.find((x) => x.variation === t.variation && !placed.has(x));
      if (u) { targets.push(u); placed.add(u); }
    } else targets.push({ contextKind: kind, values: (t.values ?? []).map(String), variation: t.variation });
  }
  for (const u of userTargets) if (!placed.has(u)) targets.push(u);
  // LaunchLightly's own shape lists every kind in `targets`.
  for (const t of ld.targets ?? []) if ((t.contextKind ?? 'user') !== 'user') targets.push({ contextKind: t.contextKind, values: t.values ?? [], variation: t.variation });
  const serve = (s: any): Serve => {
    if (s?.rollout) {
      const r = s.rollout;
      return { rollout: {
        variations: (r.variations ?? []).map((v: any) => ({ variation: v.variation, weight: v.weight, ...((v._untracked ?? v.untracked) ? { untracked: true } : {}) })),
        ...(r.bucketBy ? { bucketBy: r.bucketBy } : {}), contextKind: r.contextKind ?? 'user', ...(r.seed !== undefined && r.seed !== null ? { seed: r.seed } : {}), ...(r.kind ? { kind: r.kind } : {}),
      } as any };
    }
    return { variation: s?.variation };
  };
  return {
    on: !!ld.on,
    prerequisites: (ld.prerequisites ?? []).map((p: any) => ({ key: p.key, variation: p.variation })),
    targets,
    rules: (ld.rules ?? []).map((r: any): Rule => ({
      id: r._id ?? r.id ?? crypto.randomUUID(),
      ...(r.description ? { description: r.description } : {}),
      clauses: (r.clauses ?? []).map((cl: any) => ({ contextKind: cl.contextKind ?? 'user', attribute: cl.attribute, op: cl.op, values: cl.values ?? [], negate: !!cl.negate })),
      ...serve(r),
      ...(r.trackEvents ? { trackEvents: true } : {}),
    })),
    fallthrough: serve(ld.fallthrough ?? { variation: 0 }),
    offVariation: ld.offVariation ?? null,
    trackEvents: !!ld.trackEvents,
    trackEventsFallthrough: !!ld.trackEventsFallthrough,
  };
}

export function ldVariations(f: any) {
  return JSON.parse(f.variations).map((v: any, i: number) => ({ _id: variationId(f.id, i), value: v.value, ...(v.name ? { name: v.name } : {}), ...(v.description ? { description: v.description } : {}) }));
}

export function ldFlag(f: any, projectKey: string, envs: { key: string; name: string; config: FlagEnvConfig; version: number; updatedAt: number }[] | null) {
  const cs = JSON.parse(f.client_side);
  const n = JSON.parse(f.variations).length;
  const out: any = {
    name: f.name, kind: f.kind === 'boolean' ? 'boolean' : 'multivariate', description: f.description, key: f.key,
    _version: f.version ?? 1,
    creationDate: f.created_at, includeInSnippet: !!cs.usingEnvironmentId, clientSideAvailability: cs,
    variations: ldVariations(f), temporary: !!f.temporary, tags: JSON.parse(f.tags),
    _links: { self: link(`/api/v2/flags/${projectKey}/${f.key}`), parent: link(`/api/v2/flags/${projectKey}`) },
    ...(f.maintainer_id ? { maintainerId: f.maintainer_id } : {}),
    experiments: { baselineIdx: 0, items: [] },
    customProperties: JSON.parse(f.custom_properties ?? '{}'),
    archived: !!f.archived, ...(f.archived_at ? { archivedDate: f.archived_at } : {}),
    deprecated: !!f.deprecated,
    defaults: { onVariation: f.default_on ?? 0, offVariation: f.default_off ?? (f.kind === 'boolean' ? 1 : Math.max(0, n - 1)) },
    // LaunchLightly's own names, kept for older scripts.
    launchlightlyKind: f.kind, updatedAt: f.updated_at,
    ...(f.migration_settings ? (({ contextKind, stageCount }) => ({ purpose: 'migration', migrationSettings: { contextKind, stageCount } }))(JSON.parse(f.migration_settings)) : {}),
  };
  if (envs) {
    out.environments = Object.fromEntries(envs.map((e) => [e.key, ldEnvConfig(e.config, {
      version: e.version, updatedAt: e.updatedAt, salt: f.salt, envName: e.name, site: `/${projectKey}/${e.key}/features/${f.key}`, archived: !!f.archived,
    })]));
  }
  return out;
}

// ---- projects and environments ----

export function ldEnvironment(e: any, projectKey: string, apiKey = '') {
  return {
    _links: { self: link(`/api/v2/projects/${projectKey}/environments/${e.key}`) },
    _id: e.client_side_id, key: e.key, name: e.name, apiKey, mobileKey: e.mobile_key, color: hexColor(e.color),
    defaultTtl: e.default_ttl ?? 0, secureMode: !!e.secure_mode, defaultTrackEvents: !!e.default_track_events,
    requireComments: !!e.require_comments, confirmChanges: !!e.confirm_changes, tags: JSON.parse(e.tags ?? '[]'), critical: !!e.critical,
    approvalSettings: approvalSettings(e.approval_settings),
    // LaunchLightly's own names.
    clientSideId: e.client_side_id, sdkKeyHint: e.sdk_key_hint, version: e.version,
  };
}

export function approvalSettings(raw: string | null) {
  const s = raw ? JSON.parse(raw) : {};
  return {
    required: !!s.required, bypassApprovalsForPendingChanges: false, minNumApprovals: s.minNumApprovals ?? 1, canReviewOwnRequest: !!s.canReviewOwnRequest,
    canApplyDeclinedChanges: s.canApplyDeclinedChanges ?? true, autoApplyApprovedChanges: false, serviceKind: 'launchdarkly', serviceConfig: {},
    requiredApprovalTags: s.requiredApprovalTags ?? [],
  };
}

export function ldProject(p: any, envs?: any[], apiKeys: Record<string, string> = {}) {
  const items = envs?.map((e) => ldEnvironment(e, p.key, apiKeys[e.key] ?? ''));
  const cs = JSON.parse(p.default_client_side ?? '{"usingEnvironmentId":false,"usingMobileKey":true}');
  return {
    _links: { self: link(`/api/v2/projects/${p.key}`), environments: link(`/api/v2/projects/${p.key}/environments`) },
    _id: p.id, key: p.key, name: p.name, includeInSnippetByDefault: !!cs.usingEnvironmentId, defaultClientSideAvailability: cs,
    tags: JSON.parse(p.tags ?? '[]'),
    ...(items ? { environments: { _links: { self: link(`/api/v2/projects/${p.key}/environments`) }, totalCount: items.length, items } } : {}),
  };
}

// ---- members ----

export function ldMember(u: any) {
  const role = u.role === 'admin' ? 'admin' : u.role;
  return {
    _links: { self: link(`/api/v2/members/${u.id}`) }, _id: u.id, firstName: u.first_name ?? u.name ?? '', lastName: u.last_name ?? '',
    role, email: u.email, _pendingInvite: false, _verified: true, customRoles: JSON.parse(u.custom_roles ?? '[]'), mfa: 'disabled',
    _lastSeen: u.last_seen ?? 0, creationDate: u.created_at, name: u.name,
  };
}

/** Pagination for list endpoints: `limit` and `offset` as in LaunchDarkly's API. */
export function page<T>(c: any, items: T[], self: string) {
  const limit = Math.min(1000, Math.max(1, Number(c.req.query('limit') ?? 0) || items.length || 1));
  const offset = Math.max(0, Number(c.req.query('offset') ?? 0) || 0);
  const slice = c.req.query('limit') !== undefined || c.req.query('offset') !== undefined ? items.slice(offset, offset + limit) : items;
  const links: any = { self: link(self) };
  if (offset + limit < items.length && c.req.query('limit') !== undefined) {
    const u = new URL(c.req.url);
    u.searchParams.set('offset', String(offset + limit));
    links.next = link(`${u.pathname}${u.search}`);
  }
  return { items: slice, totalCount: items.length, _links: links };
}
