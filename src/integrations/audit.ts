// Turns an audit log row into LaunchDarkly's audit log entry shape (what LaunchDarkly's
// webhooks deliver), works out the policy actions and resource it covers, and writes the
// short sentence Slack, Teams, Mattermost and Datadog messages use.
import type { Env } from '../env';
import { evaluate, flagEnvActions, ResPart, Statement } from '../api/policy';

/** The audit row with what the joins add (see AUDIT_SELECT). */
export interface AuditRow {
  id: number; at: number; actor_id: string | null; actor_name: string; project_id: string | null; env_id: string | null;
  resource_kind: string; resource_key: string; action: string; comment: string; before: string | null; after: string | null;
  project_key: string | null; project_name: string | null; project_tags: string | null;
  env_key: string | null; env_name: string | null; env_tags: string | null; env_critical: number | null;
  flag_name: string | null; flag_tags: string | null; actor_email: string | null;
}

export const AUDIT_SELECT = `SELECT a.*, p.key AS project_key, p.name AS project_name, p.tags AS project_tags,
  e.key AS env_key, e.name AS env_name, e.tags AS env_tags, e.critical AS env_critical,
  f.name AS flag_name, f.tags AS flag_tags, u.email AS actor_email
  FROM audit_log a
  LEFT JOIN projects p ON p.id = a.project_id
  LEFT JOIN environments e ON e.id = a.env_id
  LEFT JOIN flags f ON f.project_id = a.project_id AND f.key = a.resource_key AND a.resource_kind = 'flag'
  LEFT JOIN users u ON u.id = a.actor_id`;

const parse = (s: string | null) => { try { return s ? JSON.parse(s) : null; } catch { return null; } };
const tags = (s: string | null) => { const v = parse(s); return Array.isArray(v) ? v.map(String) : []; };

/** The resource the change is about, as parts (for matching) and as LaunchDarkly's specifier. */
export function resourceOf(r: AuditRow): ResPart[] {
  const proj: ResPart = { type: 'proj', key: r.project_key ?? '*', tags: tags(r.project_tags) };
  const env: ResPart = r.env_key
    ? { type: 'env', key: r.env_key, tags: [...tags(r.env_tags), ...(r.env_critical ? ['critical'] : [])] }
    : { type: 'env', key: '*' };
  const k = r.resource_key;
  switch (r.resource_kind) {
    case 'flag': return [proj, env, { type: 'flag', key: k, tags: tags(r.flag_tags) }];
    case 'segment': return [proj, env, { type: 'segment', key: k }];
    case 'experiment': return [proj, env, { type: 'experiment', key: k }];
    case 'destination': return [proj, env, { type: 'destination', key: k }];
    case 'trigger': return [proj, env, { type: 'flag', key: k }];
    case 'project': return [{ ...proj, key: r.project_key ?? k }];
    case 'environment': return [proj, { ...env, key: k }];
    case 'metric': return [proj, { type: 'metric', key: k }];
    case 'member': return [{ type: 'member', key: k }];
    case 'token': return [{ type: 'member', key: '*' }, { type: 'token', key: k }];
    case 'role': return [{ type: 'role', key: k }];
    case 'team': return [{ type: 'team', key: k }];
    case 'webhook': return [{ type: 'webhook', key: k }];
    case 'integration': return [{ type: 'integration', key: k }];
    default: return [{ type: r.resource_kind, key: k }];
  }
}

export const specOf = (parts: ResPart[]) => parts.map((p) => `${p.type}/${p.key}`).join(':');

const changedKeys = (before: any, after: any) => {
  if (!before || !after || typeof before !== 'object' || typeof after !== 'object') return [];
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]));
};

const SETTING_ACTIONS: Record<string, string> = {
  name: 'updateName', description: 'updateDescription', tags: 'updateTags', temporary: 'updateTemporary',
  variations: 'updateFlagVariations', clientSideAvailability: 'updateClientSideFlagAvailability', includeInSnippet: 'updateClientSideFlagAvailability',
  maintainerId: 'updateMaintainer', _maintainer: 'updateMaintainer', deprecated: 'updateDeprecated', defaults: 'updateFlagDefaults',
  customProperties: 'updateFlagCustomProperties', color: 'updateColor', secureMode: 'updateSecureMode', requireComments: 'updateRequireComments',
  confirmChanges: 'updateConfirmChanges', defaultTtl: 'updateTtl', approvalSettings: 'updateApprovalSettings', critical: 'updateCritical',
  included: 'updateIncluded', excluded: 'updateExcluded', rules: 'updateRules', policy: 'updatePolicy', url: 'updateUrl', on: 'updateOn',
  statements: 'updateStatements', config: 'updateConfiguration', instructions: 'updateTriggers',
};

/** LaunchDarkly's action names for this change. */
export function actionsOf(r: AuditRow): string[] {
  const before = parse(r.before), after = parse(r.after);
  const kind = r.resource_kind, a = r.action;
  const cap = kind === 'code-reference-repository' ? 'CodeRefsRepository' : kind.charAt(0).toUpperCase() + kind.slice(1);
  if (kind === 'flag') {
    if (r.env_key && !['create', 'delete', 'archive', 'restore', 'update-settings'].includes(a)) {
      if (a === 'schedule' || a === 'cancel-schedule') return ['createFlagScheduledChanges'];
      if (a === 'request-approval') return ['createApprovalRequest'];
      const acts = flagEnvActions(before, after);
      return acts.length ? acts : ['updateOn'];
    }
    if (a === 'create') return ['createFlag'];
    if (a === 'delete') return ['deleteFlag'];
    if (a === 'archive' || a === 'restore') return ['updateGlobalArchived'];
  }
  if (kind === 'segment' && (a === 'update-members' || a === 'replace-members')) return ['updateIncluded', 'updateExcluded'];
  if (kind === 'environment' && a === 'rotate-sdk-key') return ['updateApiKey'];
  if (kind === 'environment' && a === 'rotate-mobile-key') return ['updateMobileKey'];
  if (kind === 'member') return [{ add: 'createMember', remove: 'deleteMember', 'change-role': 'updateRole', 'change-custom-roles': 'updateCustomRole' }[a] ?? 'updateMember'];
  if (kind === 'token') return [a === 'create' ? 'createAccessToken' : a === 'delete' ? 'deleteAccessToken' : 'updateAccessToken'];
  if (kind === 'trigger') return [a === 'create' ? 'createTriggers' : a === 'delete' ? 'deleteTriggers' : 'updateTriggers'];
  if (a === 'create' || a === 'import') return [`create${cap}`];
  if (a === 'delete') return [`delete${cap}`];
  const acts = [...new Set(changedKeys(before, after).map((k) => SETTING_ACTIONS[k]).filter(Boolean))];
  return acts.length ? acts : [`update${cap}`];
}

/** Does a webhook's or subscription's policy want this change? No statements means everything. */
export function wanted(statements: Statement[], r: AuditRow): boolean {
  if (!statements.length) return true;
  const res = resourceOf(r);
  return actionsOf(r).some((a) => evaluate(statements, [a], res) === 'allow');
}

const VERBS: Record<string, string> = {
  updateOn: 'changed the state of', updateTargets: 'changed the individual targets of', updateRules: 'changed the targeting rules of',
  updateFallthrough: 'changed the default rule of', updateOffVariation: 'changed the off variation of', updatePrerequisites: 'changed the prerequisites of',
  createFlag: 'created the flag', deleteFlag: 'deleted the flag', updateGlobalArchived: 'archived or restored the flag',
  createApprovalRequest: 'requested approval for a change to', createFlagScheduledChanges: 'scheduled a change to',
};

/** A plain sentence about the change, such as "Maya turned on the flag checkout in Production". */
export function sentenceOf(r: AuditRow): { title: string; detail: string } {
  const actions = actionsOf(r);
  const after = parse(r.after);
  let verb: string;
  if (r.resource_kind === 'flag' && actions.length === 1 && actions[0] === 'updateOn' && typeof after?.on === 'boolean') verb = `turned ${after.on ? 'on' : 'off'} the flag`;
  else if (VERBS[actions[0]]) verb = VERBS[actions[0]] + (VERBS[actions[0]].endsWith('flag') ? '' : ' the flag');
  else if (r.action === 'create' || r.action === 'import') verb = `created the ${r.resource_kind}`;
  else if (r.action === 'delete') verb = `deleted the ${r.resource_kind}`;
  else verb = `changed the ${r.resource_kind}`;
  const name = r.resource_kind === 'flag' && r.flag_name && r.flag_name !== r.resource_key ? `${r.flag_name} (${r.resource_key})` : r.resource_key;
  const where = r.env_name ? ` in ${r.env_name}` : '';
  const proj = r.project_name ? ` [${r.project_name}]` : '';
  return { title: `${r.actor_name} ${verb} ${name}${where}${proj}`, detail: r.comment ? `Comment: ${r.comment}` : '' };
}

/** LaunchDarkly's audit log entry for one row. */
export function ldAuditEntry(r: AuditRow, origin: string) {
  const res = resourceOf(r);
  const spec = specOf(res);
  const actions = actionsOf(r);
  const { title } = sentenceOf(r);
  const [first, ...rest] = r.actor_name.split(' ');
  const canonical = r.resource_kind === 'flag' && r.project_key ? `/api/v2/flags/${r.project_key}/${r.resource_key}`
    : r.resource_kind === 'segment' && r.project_key && r.env_key ? `/api/v2/segments/${r.project_key}/${r.env_key}/${r.resource_key}`
    : r.resource_kind === 'project' ? `/api/v2/projects/${r.resource_key}` : `/api/v2/auditlog/${r.id}`;
  return {
    _links: {
      canonical: { href: canonical, type: 'application/json' }, parent: { href: '/api/v2/auditlog', type: 'application/json' },
      self: { href: `/api/v2/auditlog/${r.id}`, type: 'application/json' },
      site: { href: r.resource_kind === 'flag' && r.project_key ? `${origin}/#/flags/${r.project_key}/${r.resource_key}` : origin, type: 'text/html' },
    },
    _id: String(r.id),
    _accountId: 'launchlightly',
    date: r.at,
    accesses: actions.map((action) => ({ action, resource: spec })),
    kind: r.resource_kind,
    name: r.resource_kind === 'flag' ? (r.flag_name ?? r.resource_key) : r.resource_key,
    description: title,
    shortDescription: actions.join(', '),
    comment: r.comment || undefined,
    member: r.actor_id ? { _links: { self: { href: `/api/v2/members/${r.actor_id}`, type: 'application/json' } }, _id: r.actor_id, email: r.actor_email ?? '', firstName: first, lastName: rest.join(' ') } : undefined,
    subject: r.actor_id ? undefined : { _links: {}, name: r.actor_name },
    titleVerb: title.slice(r.actor_name.length + 1),
    title,
    target: { _links: { canonical: { href: canonical, type: 'application/json' } }, name: r.resource_key, resources: [spec] },
    previousVersion: parse(r.before) ?? undefined,
    currentVersion: parse(r.after) ?? undefined,
    launchlightly: { action: r.action, project: r.project_key, environment: r.env_key },
  };
}

export async function auditRow(env: Env, id: number): Promise<AuditRow | null> {
  return env.DB.prepare(`${AUDIT_SELECT} WHERE a.id = ?`).bind(id).first<AuditRow>();
}
