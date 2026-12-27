// LaunchDarkly's custom role policies: statements that allow or deny actions on resources
// named with specifiers such as `proj/shop:env/production:flag/*` or
// `proj/*:env/*;critical:segment/beta-*`. A deny always wins over an allow.

export interface Statement { effect: 'allow' | 'deny'; actions?: string[]; notActions?: string[]; resources?: string[]; notResources?: string[] }
export interface ResPart { type: string; key: string; tags?: string[] }

/** `*` matches any run of characters. */
export function glob(pattern: string, value: string): boolean {
  const re = new RegExp(`^${pattern.split('*').map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`);
  return re.test(value);
}

function parseSpec(spec: string): ResPart[] {
  return spec.split(':').map((seg) => {
    const slash = seg.indexOf('/');
    const type = slash < 0 ? seg : seg.slice(0, slash);
    const rest = slash < 0 ? '*' : seg.slice(slash + 1);
    const [key, tags] = rest.split(';');
    return { type, key: key || '*', tags: tags ? tags.split(',').filter(Boolean) : undefined };
  });
}

/** Does a resource specifier cover this resource? Tags in the spec: the resource needs one of them. */
export function matchesResource(spec: string, res: ResPart[]): boolean {
  const parts = parseSpec(spec);
  if (parts.length !== res.length) return false;
  return parts.every((p, i) => {
    const r = res[i];
    if (p.type !== r.type) return false;
    if (!glob(p.key, r.key)) return false;
    if (p.tags && !p.tags.some((t) => (r.tags ?? []).includes(t))) return false;
    return true;
  });
}

function statementCovers(s: Statement, action: string, res: ResPart[]): boolean {
  const actionOk = s.actions ? s.actions.some((a) => glob(a, action)) : s.notActions ? !s.notActions.some((a) => glob(a, action)) : false;
  if (!actionOk) return false;
  return s.resources ? s.resources.some((r) => matchesResource(r, res)) : s.notResources ? !s.notResources.some((r) => matchesResource(r, res)) : false;
}

export type Verdict = 'allow' | 'deny' | 'none';

/** The verdict of a set of statements for every action (all must be allowed, none denied). */
export function evaluate(statements: Statement[], actions: string[], res: ResPart[]): Verdict {
  let all = actions.length > 0;
  for (const a of actions) {
    if (statements.some((s) => s.effect === 'deny' && statementCovers(s, a, res))) return 'deny';
    if (!statements.some((s) => s.effect === 'allow' && statementCovers(s, a, res))) all = false;
  }
  return all ? 'allow' : 'none';
}

export function validatePolicy(policy: unknown): string | null {
  if (!Array.isArray(policy) || !policy.length) return 'A role needs at least one policy statement';
  for (const s of policy as any[]) {
    if (s.effect !== 'allow' && s.effect !== 'deny') return 'effect must be allow or deny';
    if (!!s.actions === !!s.notActions) return 'Give either actions or notActions';
    if (!!s.resources === !!s.notResources) return 'Give either resources or notResources';
    for (const r of [...(s.resources ?? []), ...(s.notResources ?? [])]) if (typeof r !== 'string' || !r) return 'Resources are strings like proj/*:env/production:flag/*';
  }
  return null;
}

// ---- resources ----
export const projRes = (p: { key: string; tags?: string }): ResPart[] => [{ type: 'proj', key: p.key, tags: JSON.parse(p.tags ?? '[]') }];
export const envRes = (p: any, e: any): ResPart[] => [...projRes(p), { type: 'env', key: e.key, tags: [...JSON.parse(e.tags ?? '[]'), ...(e.critical ? ['critical'] : [])] }];
export const flagRes = (p: any, e: any | null, f: { key: string; tags?: string }): ResPart[] =>
  [...(e ? envRes(p, e) : [...projRes(p), { type: 'env', key: '*' }]), { type: 'flag', key: f.key, tags: JSON.parse(f.tags ?? '[]') }];
export const segRes = (p: any, e: any, key: string, tags = '[]'): ResPart[] => [...envRes(p, e), { type: 'segment', key, tags: JSON.parse(tags) }];

/** LaunchDarkly's flag actions for what changed between two environment configs. */
export function flagEnvActions(before: any, after: any): string[] {
  const out: string[] = [];
  const diff = (k: string) => JSON.stringify(before?.[k] ?? null) !== JSON.stringify(after?.[k] ?? null);
  if (diff('on')) out.push('updateOn');
  if (diff('targets')) out.push('updateTargets');
  if (diff('rules')) out.push('updateRules');
  if (diff('fallthrough')) out.push('updateFallthrough');
  if (diff('offVariation')) out.push('updateOffVariation');
  if (diff('prerequisites')) out.push('updatePrerequisites');
  if (diff('trackEvents') || diff('trackEventsFallthrough')) out.push('updateTrackEvents');
  return out;
}

/** LaunchDarkly's flag actions for project-level setting changes. */
export function flagSettingActions(before: any, after: any): string[] {
  const map: [string, string][] = [['name', 'updateName'], ['description', 'updateDescription'], ['tags', 'updateTags'], ['temporary', 'updateTemporary'],
    ['client_side', 'updateClientSideFlagAvailability'], ['variations', 'updateFlagVariations'], ['custom_properties', 'updateFlagCustomProperties'],
    ['maintainer_id', 'updateMaintainer'], ['deprecated', 'updateDeprecated'], ['default_on', 'updateFlagDefaults'], ['default_off', 'updateFlagDefaults']];
  const out = new Set<string>();
  for (const [k, a] of map) if (before[k] !== after[k]) out.add(a);
  if (before.archived !== after.archived) out.add('archiveFlag');
  return [...out];
}
