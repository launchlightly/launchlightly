export class ApiError extends Error {
  constructor(public status: number, message: string, public code = '') { super(message); }
}

export async function api<T = any>(path: string, opts: { method?: string; body?: unknown } = {}): Promise<T> {
  const res = await fetch(`/api/v2${path}`, {
    method: opts.method ?? (opts.body !== undefined ? 'POST' : 'GET'),
    // The REST API answers in LaunchDarkly's shapes; the dashboard reads LaunchLightly's own.
    headers: { 'X-LaunchLightly-Shape': 'internal', ...(opts.body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    credentials: 'same-origin',
  });
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data.message ?? `Request failed (${res.status})`, data.code ?? '');
  return data as T;
}

export type FlagKind = 'boolean' | 'string' | 'number' | 'json';
export interface Variation { value: unknown; name?: string; description?: string }
export interface Clause { contextKind?: string; attribute: string; op: string; values: unknown[]; negate?: boolean }
export interface Rollout { variations: { variation: number; weight: number }[]; bucketBy?: string; contextKind?: string }
export interface Serve { variation?: number; rollout?: Rollout }
export interface Rule extends Serve { id: string; description?: string; clauses: Clause[] }
export interface Target { contextKind: string; values: string[]; variation: number }
export interface EnvConfig {
  on: boolean;
  prerequisites: { key: string; variation: number }[];
  targets: Target[];
  rules: Rule[];
  fallthrough: Serve;
  offVariation: number | null;
  _version?: number;
  lastModified?: number;
}
export interface Environment {
  key: string; name: string; color: string; clientSideId: string; mobileKey: string; sdkKeyHint: string; secureMode: boolean;
  requireComments?: boolean; approvalSettings?: { required: boolean; minNumApprovals: number; canReviewOwnRequest: boolean; requiredApprovalTags: string[] };
}
export interface Project { key: string; name: string; environments: Environment[] }
export interface FlagSummary {
  key: string; name: string; description: string; kind: FlagKind; variations: Variation[]; tags: string[]; temporary: boolean;
  archived: boolean; creationDate: number; updatedAt: number;
  clientSideAvailability: { usingEnvironmentId: boolean; usingMobileKey: boolean };
  environments: Record<string, { on: boolean; version: number; lastModified: number; rules: number; targets: number }>;
}
export interface Flag extends Omit<FlagSummary, 'environments'> { environments: Record<string, EnvConfig> }
export interface Segment {
  key: string; name: string; description: string; version: number; updatedAt: number;
  included: string[]; excluded: string[]; rules: { id: string; clauses: Clause[]; weight?: number; bucketBy?: string }[];
  unbounded?: boolean; unboundedContextKind?: string; memberCount?: number;
}

export const OPERATORS: { op: string; label: string; numeric?: boolean }[] = [
  { op: 'in', label: 'is one of' },
  { op: 'endsWith', label: 'ends with' },
  { op: 'startsWith', label: 'starts with' },
  { op: 'matches', label: 'matches regex' },
  { op: 'contains', label: 'contains' },
  { op: 'lessThan', label: '<', numeric: true },
  { op: 'lessThanOrEqual', label: '<=', numeric: true },
  { op: 'greaterThan', label: '>', numeric: true },
  { op: 'greaterThanOrEqual', label: '>=', numeric: true },
  { op: 'before', label: 'is before (date)' },
  { op: 'after', label: 'is after (date)' },
  { op: 'semVerEqual', label: 'semver =' },
  { op: 'semVerLessThan', label: 'semver <' },
  { op: 'semVerGreaterThan', label: 'semver >' },
  { op: 'segmentMatch', label: 'is in segment' },
];

export const fmtValue = (v: unknown) => (typeof v === 'string' ? v : JSON.stringify(v));
export const fmtDate = (ms: number) => new Date(ms).toLocaleString();
export const ago = (ms: number) => {
  const s = Math.round((Date.now() - ms) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
};
export const newRuleId = () => crypto.randomUUID();
