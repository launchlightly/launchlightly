// Turns what the dashboard stores into the flag and segment JSON that LaunchDarkly's
// SDKs read. Field names and meanings follow the SDKs' own data model
// (js-core packages/shared/sdk-server/src/evaluation/data and go-server-sdk-evaluation).

export const OPERATORS = [
  'in', 'endsWith', 'startsWith', 'matches', 'contains',
  'lessThan', 'lessThanOrEqual', 'greaterThan', 'greaterThanOrEqual',
  'before', 'after', 'semVerEqual', 'semVerLessThan', 'semVerGreaterThan', 'segmentMatch',
] as const;

export type FlagKind = 'boolean' | 'string' | 'number' | 'json';

export interface Variation { value: unknown; name?: string; description?: string }
export interface Clause { contextKind?: string; attribute: string; op: string; values: unknown[]; negate?: boolean }
export interface WeightedVariation { variation: number; weight: number; untracked?: boolean }
export interface Rollout { variations: WeightedVariation[]; bucketBy?: string; contextKind?: string; seed?: number }
export interface Serve { variation?: number; rollout?: Rollout }
export interface Rule extends Serve { id: string; description?: string; clauses: Clause[]; trackEvents?: boolean }
export interface Target { contextKind: string; values: string[]; variation: number }

export interface FlagEnvConfig {
  on: boolean;
  prerequisites: { key: string; variation: number }[];
  targets: Target[];
  rules: Rule[];
  fallthrough: Serve;
  offVariation: number | null;
  trackEvents?: boolean;
  trackEventsFallthrough?: boolean;
  /** Set by the importer: LaunchDarkly salts each environment separately, and percentage
   *  rollouts only keep the same users if that salt is kept. Unset flags use the flag's salt. */
  salt?: string;
}

export interface FlagDef {
  key: string;
  kind: FlagKind;
  variations: Variation[];
  salt: string;
  clientSide: { usingEnvironmentId: boolean; usingMobileKey: boolean };
  /** Set for migration flags; SDKs read checkRatio to sample consistency checks. */
  migration?: { checkRatio?: number };
}

export interface SegmentRule { id: string; clauses: Clause[]; weight?: number; bucketBy?: string; rolloutContextKind?: string }
export interface SegmentConfig {
  included: string[];
  excluded: string[];
  includedContexts: { contextKind: string; values: string[] }[];
  excludedContexts: { contextKind: string; values: string[] }[];
  rules: SegmentRule[];
}

export class ValidationError extends Error {}

const isInt = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n);

export function defaultEnvConfig(kind: FlagKind, n: number, on?: number, off?: number): FlagEnvConfig {
  return {
    on: false,
    prerequisites: [],
    targets: [],
    rules: [],
    fallthrough: { variation: on ?? 0 },
    offVariation: off ?? (kind === 'boolean' ? 1 : Math.max(0, n - 1)),
  };
}

export function validateVariations(kind: FlagKind, variations: Variation[]): void {
  if (!Array.isArray(variations) || variations.length < 1) throw new ValidationError('A flag needs at least one variation');
  if (kind === 'boolean') {
    if (variations.length !== 2 || variations[0].value !== true || variations[1].value !== false) {
      throw new ValidationError('Boolean flags have exactly two variations: true, then false');
    }
    return;
  }
  const seen = new Set<string>();
  for (const v of variations) {
    const ok = kind === 'string' ? typeof v.value === 'string'
      : kind === 'number' ? typeof v.value === 'number' && Number.isFinite(v.value)
      : v.value !== undefined;
    if (!ok) throw new ValidationError(`Every variation of a ${kind} flag must be a ${kind}`);
    const s = JSON.stringify(v.value);
    if (seen.has(s)) throw new ValidationError(`Variation ${s} appears twice`);
    seen.add(s);
  }
}

function checkVariation(i: unknown, n: number, where: string) {
  if (!isInt(i) || i < 0 || i >= n) throw new ValidationError(`${where}: variation must be 0 to ${n - 1}`);
}

function checkClauses(clauses: Clause[], where: string) {
  if (!Array.isArray(clauses) || clauses.length === 0) throw new ValidationError(`${where}: needs at least one condition`);
  for (const c of clauses) {
    if (!(OPERATORS as readonly string[]).includes(c.op)) throw new ValidationError(`${where}: unknown operator ${c.op}`);
    if (c.op !== 'segmentMatch' && (typeof c.attribute !== 'string' || !c.attribute)) throw new ValidationError(`${where}: attribute is required`);
    if (!Array.isArray(c.values) || c.values.length === 0) throw new ValidationError(`${where}: needs at least one value`);
    if (c.op === 'matches') {
      for (const v of c.values) {
        try { new RegExp(String(v)); } catch { throw new ValidationError(`${where}: invalid regular expression ${v}`); }
      }
    }
  }
}

function checkServe(s: Serve, n: number, where: string) {
  if (s.rollout) {
    const r = s.rollout;
    if (!Array.isArray(r.variations) || r.variations.length === 0) throw new ValidationError(`${where}: rollout needs variations`);
    let sum = 0;
    for (const wv of r.variations) {
      checkVariation(wv.variation, n, where);
      if (!isInt(wv.weight) || wv.weight < 0) throw new ValidationError(`${where}: weights must be whole numbers`);
      sum += wv.weight;
    }
    if (sum !== 100000) throw new ValidationError(`${where}: rollout weights must add up to 100% (got ${sum / 1000}%)`);
  } else {
    checkVariation(s.variation, n, where);
  }
}

export function validateEnvConfig(cfg: FlagEnvConfig, n: number): void {
  if (typeof cfg.on !== 'boolean') throw new ValidationError('on must be true or false');
  if (cfg.offVariation !== null) checkVariation(cfg.offVariation, n, 'Off variation');
  checkServe(cfg.fallthrough ?? {}, n, 'Default rule');
  const ids = new Set<string>();
  (cfg.rules ?? []).forEach((r, i) => {
    if (!r.id) throw new ValidationError(`Rule ${i + 1}: missing id`);
    if (ids.has(r.id)) throw new ValidationError(`Rule ${i + 1}: duplicate id`);
    ids.add(r.id);
    checkClauses(r.clauses, `Rule ${i + 1}`);
    checkServe(r, n, `Rule ${i + 1}`);
  });
  for (const t of cfg.targets ?? []) {
    checkVariation(t.variation, n, 'Individual targets');
    if (!t.contextKind || !Array.isArray(t.values)) throw new ValidationError('Individual targets need a context kind and keys');
  }
  for (const p of cfg.prerequisites ?? []) {
    if (!p.key || !isInt(p.variation) || p.variation < 0) throw new ValidationError('Prerequisites need a flag and a variation');
  }
}

export function validateSegmentConfig(cfg: SegmentConfig): void {
  for (const k of ['included', 'excluded'] as const) {
    if (!Array.isArray(cfg[k]) || cfg[k].some((v) => typeof v !== 'string')) throw new ValidationError(`${k} must be a list of keys`);
  }
  (cfg.rules ?? []).forEach((r, i) => {
    checkClauses(r.clauses, `Segment rule ${i + 1}`);
    if (r.weight !== undefined && r.weight !== null && (!isInt(r.weight) || r.weight < 0 || r.weight > 100000)) {
      throw new ValidationError(`Segment rule ${i + 1}: percentage must be 0 to 100`);
    }
  });
}

const serveJson = (s: Serve) => (s.rollout ? { rollout: { ...s.rollout } } : { variation: s.variation });

/** Keys of the segments that these rules test for. */
export const segmentRefs = (rules: { clauses: Clause[] }[] | undefined): string[] =>
  (rules ?? []).flatMap((r) => r.clauses.filter((c) => c.op === 'segmentMatch').flatMap((c) => c.values.map(String)));

export function compileFlag(def: FlagDef, cfg: FlagEnvConfig, version: number): Record<string, unknown> {
  const userTargets = (cfg.targets ?? []).filter((t) => t.contextKind === 'user');
  const otherTargets = (cfg.targets ?? []).filter((t) => t.contextKind !== 'user');
  // With only user targets the SDKs read `targets`. When other kinds exist, `contextTargets`
  // lists every target in order, and user entries carry empty values pointing back at `targets`.
  const contextTargets = otherTargets.length
    ? (cfg.targets ?? []).map((t) => ({ contextKind: t.contextKind, variation: t.variation, values: t.contextKind === 'user' ? [] : t.values }))
    : [];
  return {
    key: def.key,
    version,
    on: cfg.on,
    prerequisites: cfg.prerequisites ?? [],
    targets: userTargets.map((t) => ({ values: t.values, variation: t.variation })),
    contextTargets,
    rules: (cfg.rules ?? []).map((r) => ({
      id: r.id,
      clauses: r.clauses.map((c) => ({ contextKind: c.contextKind ?? 'user', attribute: c.attribute, op: c.op, values: c.values, negate: !!c.negate })),
      ...serveJson(r),
      trackEvents: !!r.trackEvents,
    })),
    fallthrough: serveJson(cfg.fallthrough),
    offVariation: cfg.offVariation,
    variations: def.variations.map((v) => v.value),
    salt: cfg.salt ?? def.salt,
    trackEvents: !!cfg.trackEvents,
    trackEventsFallthrough: !!cfg.trackEventsFallthrough,
    debugEventsUntilDate: null,
    clientSide: def.clientSide.usingEnvironmentId,
    clientSideAvailability: def.clientSide,
    deleted: false,
    ...(def.migration ? { migration: def.migration.checkRatio !== undefined ? { checkRatio: def.migration.checkRatio } : {} } : {}),
  };
}

/** Members of a big segment, all of one context kind. */
export interface BigMembers { contextKind: string; included: Set<string>; excluded: Set<string> }

export function compileSegment(key: string, salt: string, cfg: SegmentConfig, version: number, big?: BigMembers): Record<string, unknown> {
  // Big segment members are merged into the ordinary lists, so every SDK (server, edge or
  // our own evaluator for client SDKs) evaluates them with no big segment store.
  let included = cfg.included ?? [], excluded = cfg.excluded ?? [];
  let includedContexts = cfg.includedContexts ?? [], excludedContexts = cfg.excludedContexts ?? [];
  if (big && (big.included.size || big.excluded.size)) {
    if (big.contextKind === 'user') {
      included = [...included, ...big.included];
      excluded = [...excluded, ...big.excluded];
    } else {
      if (big.included.size) includedContexts = [...includedContexts, { contextKind: big.contextKind, values: [...big.included] }];
      if (big.excluded.size) excludedContexts = [...excludedContexts, { contextKind: big.contextKind, values: [...big.excluded] }];
    }
  }
  return {
    key,
    version,
    included,
    excluded,
    includedContexts,
    excludedContexts,
    rules: (cfg.rules ?? []).map((r) => ({
      id: r.id,
      clauses: r.clauses.map((c) => ({ contextKind: c.contextKind ?? 'user', attribute: c.attribute, op: c.op, values: c.values, negate: !!c.negate })),
      ...(r.weight !== undefined && r.weight !== null ? { weight: r.weight, bucketBy: r.bucketBy ?? 'key', rolloutContextKind: r.rolloutContextKind ?? 'user' } : {}),
    })),
    salt,
    deleted: false,
  };
}

/** Throws if following prerequisites from `start` leads back to it. */
export function checkPrerequisiteCycle(start: string, lookup: (key: string) => { key: string }[] | undefined): void {
  const seen = new Set<string>();
  const walk = (key: string) => {
    for (const p of lookup(key) ?? []) {
      if (p.key === start) throw new ValidationError(`Prerequisite loop: ${start} depends on itself through ${key}`);
      if (!seen.has(p.key)) { seen.add(p.key); walk(p.key); }
    }
  };
  walk(start);
}
