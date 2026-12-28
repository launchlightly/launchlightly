// Data export: SDK events (evaluations, custom events, identifies, page views and clicks)
// forwarded to destinations as they arrive. Kinds: segment, mparticle and azure-event-hubs
// with LaunchDarkly's config fields, plus http, which posts the raw events as JSON.
import type { Env } from '../env';
import { hmac } from '../crypto';

export const DESTINATION_KINDS: Record<string, { required: string[]; secret: string[] }> = {
  segment: { required: ['writeKey'], secret: ['writeKey'] },
  mparticle: { required: ['apiKey', 'secret', 'environment'], secret: ['apiKey', 'secret'] },
  'azure-event-hubs': { required: ['namespace', 'name', 'policyName', 'policyKey'], secret: ['policyKey'] },
  http: { required: ['url'], secret: ['secret'] },
};
const NEEDS_CLOUD_ACCOUNT = ['kinesis', 'google-pubsub', 'snowflake', 'snowflake-v2', 'redshift', 'bigquery', 'databricks'];

export function validateDestination(kind: unknown, cfg: any): string | null {
  if (typeof kind === 'string' && NEEDS_CLOUD_ACCOUNT.includes(kind)) {
    return `LaunchLightly can't export to ${kind}: it needs LaunchDarkly's own cloud account. Use segment, mparticle, azure-event-hubs or http`;
  }
  const spec = DESTINATION_KINDS[String(kind)];
  if (!spec) return `kind must be one of ${Object.keys(DESTINATION_KINDS).join(', ')}`;
  if (!cfg || typeof cfg !== 'object') return 'config is required';
  for (const k of spec.required) if (cfg[k] === undefined || cfg[k] === '') return `config.${k} is required`;
  for (const k of ['url', 'endpoint']) if (cfg[k] !== undefined && cfg[k] !== '') {
    try { const u = new URL(String(cfg[k])); if (!['http:', 'https:'].includes(u.protocol)) throw 0; } catch { return `config.${k} must be an http or https URL`; }
  }
  if (kind === 'mparticle' && cfg.userIdentities !== undefined) {
    try {
      const v = typeof cfg.userIdentities === 'string' ? JSON.parse(cfg.userIdentities) : cfg.userIdentities;
      if (!Array.isArray(v) || v.some((x: any) => typeof x?.ldContextKind !== 'string' || typeof x?.mparticleUserIdentity !== 'string')) throw 0;
    } catch { return 'config.userIdentities must be a list of { ldContextKind, mparticleUserIdentity }'; }
  }
  return null;
}

const obfuscate = (v: unknown) => (typeof v === 'string' && v.length ? `****${v.slice(-4)}` : v);

export function destinationJson(d: any, projectKey: string, envKey: string) {
  const cfg = JSON.parse(d.config);
  for (const k of DESTINATION_KINDS[d.kind]?.secret ?? []) if (k in cfg) cfg[k] = obfuscate(cfg[k]);
  return {
    _id: d.id, _links: { self: { href: `/api/v2/destinations/${projectKey}/${envKey}/${d.id}`, type: 'application/json' }, parent: { href: `/api/v2/destinations/${projectKey}/${envKey}`, type: 'application/json' } },
    name: d.name, kind: d.kind, version: d.version, config: cfg, on: !!d.on_, createdAt: d.created_at, maintainerId: d.maintainer_id ?? undefined,
    _status: { sentCount: d.sent_count ?? 0, lastSentAt: d.last_sent_at ?? undefined, lastError: d.last_error ?? undefined, lastErrorAt: d.last_error_at ?? undefined },
  };
}

// ---- which destinations an environment has (cached briefly per isolate) ----

interface Dest { id: string; kind: string; config: any; projectKey: string; envKey: string }
const cache = new Map<string, { list: Dest[]; until: number }>();
export const forgetDestinations = (envId: string) => cache.delete(envId);

async function destinationsFor(env: Env, envId: string): Promise<Dest[]> {
  const hit = cache.get(envId);
  if (hit && hit.until > Date.now()) return hit.list;
  const rows = await env.DB.prepare(`SELECT d.id, d.kind, d.config, p.key AS project_key, e.key AS env_key FROM destinations d
    JOIN projects p ON p.id = d.project_id JOIN environments e ON e.id = d.env_id WHERE d.env_id = ? AND d.on_ = 1`).bind(envId).all<any>();
  const list = rows.results.map((r) => ({ id: r.id, kind: r.kind, config: JSON.parse(r.config), projectKey: r.project_key, envKey: r.env_key }));
  cache.set(envId, { list, until: Date.now() + 30_000 });
  return list;
}

// ---- event helpers ----

/** The context's keys by kind, from a full context or from `contextKeys`. */
function keysOf(ev: any): Record<string, string> {
  if (ev.contextKeys && typeof ev.contextKeys === 'object') return Object.fromEntries(Object.entries(ev.contextKeys).map(([k, v]) => [k, String(v)]));
  const ctx = ev.context ?? (ev.user ? { kind: 'user', ...ev.user } : null);
  if (!ctx || typeof ctx !== 'object') return {};
  if (ctx.kind === 'multi') return Object.fromEntries(Object.entries(ctx).filter(([k]) => k !== 'kind').map(([k, v]: [string, any]) => [k, String(v?.key ?? '')]));
  return ctx.key !== undefined ? { [ctx.kind ?? 'user']: String(ctx.key) } : {};
}
const isAnonymous = (ev: any) => !!(ev.context?.anonymous ?? ev.user?.anonymous);
const attrsOf = (ev: any) => {
  const ctx = ev.context ?? ev.user ?? {};
  if (ctx.kind === 'multi') return Object.fromEntries(Object.entries(ctx).filter(([k]) => k !== 'kind'));
  const { _meta, ...rest } = ctx;
  return rest;
};
const EXPORTED = new Set(['feature', 'custom', 'identify', 'pageview', 'click', 'debug']);

// ---- per-destination formats ----

function segmentBatch(events: any[], cfg: any) {
  const userKind = cfg.userIDContextKind || 'user';
  const anonKind = cfg.anonymousIDContextKind || '';
  const out: any[] = [];
  for (const ev of events) {
    const keys = keysOf(ev);
    const ids: any = {};
    if (anonKind && keys[anonKind]) ids.anonymousId = keys[anonKind];
    if (keys[userKind]) { if (isAnonymous(ev) && !ids.anonymousId) ids.anonymousId = keys[userKind]; else ids.userId = keys[userKind]; }
    if (!ids.userId && !ids.anonymousId) continue;
    const base = { ...ids, messageId: crypto.randomUUID(), timestamp: new Date(ev.creationDate ?? Date.now()).toISOString(), context: { library: { name: 'launchlightly' } } };
    if (ev.kind === 'feature' || ev.kind === 'debug') out.push({ ...base, type: 'track', event: 'Feature Flag Evaluated', properties: { flagKey: ev.key, variation: ev.variation, value: ev.value, version: ev.version, default: ev.default, reason: ev.reason } });
    else if (ev.kind === 'custom') out.push({ ...base, type: 'track', event: ev.key, properties: { ...(ev.data && typeof ev.data === 'object' && !Array.isArray(ev.data) ? ev.data : ev.data !== undefined ? { data: ev.data } : {}), ...(ev.metricValue !== undefined ? { metricValue: ev.metricValue } : {}) } });
    else if (ev.kind === 'identify') out.push({ ...base, type: 'identify', traits: attrsOf(ev) });
    else if (ev.kind === 'pageview') out.push({ ...base, type: 'page', name: ev.key, properties: { url: ev.url } });
    else if (ev.kind === 'click') out.push({ ...base, type: 'track', event: 'Click', properties: { goal: ev.key, url: ev.url, selector: ev.selector } });
  }
  return out;
}

function mparticleBatches(events: any[], cfg: any) {
  let mapping: { ldContextKind: string; mparticleUserIdentity: string }[] = [];
  try { mapping = typeof cfg.userIdentities === 'string' ? JSON.parse(cfg.userIdentities) : cfg.userIdentities ?? []; } catch { /* validated on save */ }
  if (!mapping.length) mapping = [{ ldContextKind: 'user', mparticleUserIdentity: cfg.userIdentity || 'customer_id' }];
  const byIdentity = new Map<string, { user_identities: Record<string, string>; events: any[] }>();
  for (const ev of events) {
    const keys = keysOf(ev);
    const ids: Record<string, string> = {};
    for (const m of mapping) if (keys[m.ldContextKind]) ids[isAnonymous(ev) && cfg.anonymousUserIdentity ? cfg.anonymousUserIdentity : m.mparticleUserIdentity] = keys[m.ldContextKind];
    if (!Object.keys(ids).length) continue;
    const name = ev.kind === 'custom' ? ev.key : ev.kind === 'feature' || ev.kind === 'debug' ? 'Feature Flag Evaluated' : ev.kind === 'pageview' ? 'Page View' : ev.kind === 'click' ? 'Click' : null;
    if (!name) continue;
    const attrs: Record<string, string> = {};
    const add = (k: string, v: unknown) => { if (v !== undefined && v !== null) attrs[k] = typeof v === 'string' ? v : JSON.stringify(v); };
    if (ev.kind === 'feature' || ev.kind === 'debug') { add('flagKey', ev.key); add('variation', ev.variation); add('value', ev.value); add('version', ev.version); }
    if (ev.kind === 'custom') { if (ev.data && typeof ev.data === 'object') for (const [k, v] of Object.entries(ev.data)) add(k, v); add('metricValue', ev.metricValue); }
    if (ev.kind === 'pageview' || ev.kind === 'click') { add('goal', ev.key); add('url', ev.url); }
    const k = JSON.stringify(ids);
    if (!byIdentity.has(k)) byIdentity.set(k, { user_identities: ids, events: [] });
    byIdentity.get(k)!.events.push({ event_type: 'custom_event', data: { event_name: name, custom_event_type: 'other', custom_attributes: attrs, timestamp_unixtime_ms: ev.creationDate ?? Date.now() } });
  }
  return [...byIdentity.values()].map((b) => ({ environment: cfg.environment === 'development' ? 'development' : 'production', ...b }));
}

async function azureSas(cfg: any): Promise<string> {
  const uri = encodeURIComponent(`https://${cfg.namespace}.servicebus.windows.net/${cfg.name}`.toLowerCase());
  const expiry = Math.floor(Date.now() / 1000) + 3600;
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(cfg.policyKey), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${uri}\n${expiry}`)))));
  return `SharedAccessSignature sr=${uri}&sig=${encodeURIComponent(sig)}&se=${expiry}&skn=${cfg.policyName}`;
}

async function send(d: Dest, events: any[]): Promise<number> {
  const cfg = d.config;
  const post = async (url: string, headers: Record<string, string>, body: unknown) => {
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'User-Agent': 'LaunchLightly-DataExport/1', ...headers }, body: JSON.stringify(body), signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text().catch(() => '')).slice(0, 200)}`);
    await res.body?.cancel();
  };
  switch (d.kind) {
    case 'http': {
      const body = JSON.stringify({ project: d.projectKey, environment: d.envKey, sentAt: Date.now(), events });
      const headers: Record<string, string> = { 'Content-Type': 'application/json', 'User-Agent': 'LaunchLightly-DataExport/1' };
      if (cfg.secret) headers['X-LaunchLightly-Signature'] = await hmac(cfg.secret, body);
      const res = await fetch(cfg.url, { method: 'POST', headers, body, signal: AbortSignal.timeout(10_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      await res.body?.cancel();
      return events.length;
    }
    case 'segment': {
      const batch = segmentBatch(events, cfg);
      if (!batch.length) return 0;
      await post(`${String(cfg.endpoint || 'https://api.segment.io').replace(/\/$/, '')}/v1/batch`, { Authorization: `Basic ${btoa(`${cfg.writeKey}:`)}` }, { batch, sentAt: new Date().toISOString() });
      return batch.length;
    }
    case 'mparticle': {
      const batches = mparticleBatches(events, cfg);
      if (!batches.length) return 0;
      await post(`${String(cfg.endpoint || 'https://s2s.mparticle.com').replace(/\/$/, '')}/v2/bulkevents`, { Authorization: `Basic ${btoa(`${cfg.apiKey}:${cfg.secret}`)}` }, batches);
      return batches.reduce((n, b) => n + b.events.length, 0);
    }
    case 'azure-event-hubs': {
      const base = String(cfg.endpoint || `https://${cfg.namespace}.servicebus.windows.net`).replace(/\/$/, '');
      const res = await fetch(`${base}/${cfg.name}/messages?timeout=60&api-version=2014-01`, {
        method: 'POST', signal: AbortSignal.timeout(10_000),
        headers: { 'Content-Type': 'application/vnd.microsoft.servicebus.json', Authorization: await azureSas(cfg) },
        body: JSON.stringify(events.map((e) => ({ Body: JSON.stringify(e) }))),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      await res.body?.cancel();
      return events.length;
    }
  }
  return 0;
}

/** Sends one post's events to the environment's destinations. Failures are recorded, not retried. */
export async function exportEvents(env: Env, envId: string, source: string, body: unknown): Promise<void> {
  const raw = Array.isArray(body) ? body : body && typeof body === 'object' ? [body] : [];
  if (!raw.length) return;
  const dests = await destinationsFor(env, envId);
  if (!dests.length) return;
  const receivedAt = Date.now();
  const events = raw.filter((e: any) => e && EXPORTED.has(e.kind));
  if (!events.length) return;
  await Promise.all(dests.map(async (d) => {
    const enriched = events.map((e: any) => ({ ...e, projectKey: d.projectKey, environmentKey: d.envKey, source, receivedAt }));
    try {
      const n = await send(d, enriched);
      if (n) await env.DB.prepare('UPDATE destinations SET sent_count = sent_count + ?, last_sent_at = ? WHERE id = ?').bind(n, Date.now(), d.id).run();
    } catch (e: any) {
      await env.DB.prepare('UPDATE destinations SET last_error = ?, last_error_at = ? WHERE id = ?').bind(String(e?.message ?? e).slice(0, 300), Date.now(), d.id).run();
    }
  }));
}
