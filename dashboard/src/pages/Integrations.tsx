import { useState } from 'react';
import { ago, api } from '../api';
import { PageProps } from '../nav';
import { CopyBox, Modal, Switch, useAsync, useToast } from '../ui';

interface Webhook { _id: string; name?: string; url: string; secret?: string; statements?: any[]; on: boolean; tags: string[] }
interface Sub { _id: string; kind: string; name: string; config: Record<string, string>; statements: any[]; on: boolean; _status?: { successCount: number; errorCount: number; lastError?: string } }
interface Dest { _id: string; kind: string; name: string; config: Record<string, string>; on: boolean; version: number; _status: { sentCount: number; lastSentAt?: number; lastError?: string } }
interface Delivery { _id: number; status: string; attempts: number; responseCode: number | null; error: string | null; createdAt: number; title: string }

const SUB_KINDS: [string, string, string[]][] = [
  ['slack', 'Slack (incoming webhook)', ['url']], ['msteams', 'Microsoft Teams (workflow webhook)', ['url']],
  ['mattermost', 'Mattermost (incoming webhook)', ['url']], ['datadog', 'Datadog events', ['apiKey', 'hostURL']],
];
const DEST_KINDS: [string, string, string[]][] = [
  ['http', 'HTTP endpoint (raw events as JSON)', ['url', 'secret']], ['segment', 'Segment', ['writeKey', 'userIDContextKind', 'anonymousIDContextKind']],
  ['mparticle', 'mParticle', ['apiKey', 'secret', 'environment', 'userIdentities']], ['azure-event-hubs', 'Azure Event Hubs', ['namespace', 'name', 'policyName', 'policyKey']],
];
const policyFor = (project: string) => JSON.stringify([{ effect: 'allow', actions: ['*'], resources: [`proj/${project}:env/production:flag/*`] }], null, 2);

function Deliveries({ path, onClose }: { path: string; onClose: () => void }) {
  const list = useAsync(() => api<{ items: Delivery[] }>(path), [path]);
  return (
    <Modal title="Recent deliveries" onClose={onClose} wide>
      {(list.data?.items.length ?? 0) === 0 ? <div className="empty">Nothing sent yet.</div> : <table>
        <thead><tr><th>Change</th><th>Result</th><th>Tries</th></tr></thead>
        <tbody>{list.data!.items.map((d) => <tr key={d._id}><td>{d.title}<div className="muted small">{ago(d.createdAt)}</div></td>
          <td><span className={`pill ${d.status === 'ok' ? 'on' : 'off'}`}>{d.status === 'ok' ? `Sent (${d.responseCode})` : d.status === 'pending' ? 'Retrying' : 'Failed'}</span>
            {d.error && <div className="muted small">{d.error}</div>}</td><td>{d.attempts}</td></tr>)}</tbody></table>}
    </Modal>
  );
}

function ConfigFields({ fields, value, onChange }: { fields: string[]; value: Record<string, string>; onChange: (v: Record<string, string>) => void }) {
  return <>{fields.map((f) => <label key={f} className="field"><span className="mono">{f}</span>
    <input value={value[f] ?? ''} onChange={(e) => onChange({ ...value, [f]: e.target.value })} /></label>)}</>;
}

export function IntegrationsPage({ project, envKey, user }: PageProps) {
  const toast = useToast();
  const admin = user.role === 'admin';
  const hooks = useAsync(() => (admin ? api<{ items: Webhook[] }>('/webhooks') : Promise.resolve({ items: [] })), [admin]);
  const subs = useAsync(async () => {
    if (!admin) return [] as Sub[];
    const all = await Promise.all(SUB_KINDS.map(([k]) => api<{ items: Sub[] }>(`/integrations/${k}`)));
    return all.flatMap((r) => r.items);
  }, [admin]);
  const dests = useAsync(() => (admin ? api<{ items: Dest[] }>(`/destinations/${project.key}/${envKey}`) : Promise.resolve({ items: [] })), [admin, project.key, envKey]);
  const [hookForm, setHookForm] = useState<{ id?: string; name: string; url: string; secret: string; policy: string } | null>(null);
  const [subForm, setSubForm] = useState<{ kind: string; name: string; config: Record<string, string>; policy: string } | null>(null);
  const [destForm, setDestForm] = useState<{ kind: string; name: string; config: Record<string, string> } | null>(null);
  const [deliveries, setDeliveries] = useState<string | null>(null);
  const env = project.environments.find((e) => e.key === envKey);
  const run = async (fn: () => Promise<any>, ok: string, after: () => void) => { try { await fn(); toast(ok); after(); } catch (x: any) { toast(x.message, true); } };
  const parsePolicy = (text: string) => { const t = text.trim(); return t ? JSON.parse(t) : []; };
  if (!admin) return <div className="stack"><h1>Integrations</h1><div className="empty">Only admins can manage webhooks, notifications and data export.</div></div>;

  return (
    <div className="stack">
      <div><h1>Integrations</h1><div className="muted">Tell other tools when something changes, and send SDK events where your team analyses them.</div></div>

      <div className="card" style={{ padding: 0 }}>
        <div className="spread" style={{ padding: 12 }}><div><h3>Webhooks</h3><div className="muted small">LaunchDarkly's webhook format, signed with X-LD-Signature. Failed deliveries are retried.</div></div>
          <button className="primary" onClick={() => setHookForm({ name: '', url: '', secret: '', policy: policyFor(project.key) })}>Add webhook</button></div>
        {(hooks.data?.items.length ?? 0) === 0 ? <div className="empty">No webhooks.</div> : <table>
          <thead><tr><th>Webhook</th><th>Sends</th><th>On</th><th /></tr></thead>
          <tbody>{hooks.data!.items.map((w) => <tr key={w._id}>
            <td><b>{w.name || 'Webhook'}</b><div className="mono muted small">{w.url}</div></td>
            <td className="small mono">{w.statements?.map((s) => s.resources?.join(', ')).join('; ') || 'Every change'}</td>
            <td><Switch label="Webhook on" on={w.on} onChange={(v) => run(() => api(`/webhooks/${w._id}`, { method: 'PATCH', body: [{ op: 'replace', path: '/on', value: v }] }), v ? 'Webhook on' : 'Webhook off', hooks.reload)} /></td>
            <td className="row"><button className="ghost" onClick={() => setDeliveries(`/webhooks/${w._id}/deliveries`)}>Deliveries</button>
              <button className="ghost" onClick={() => setHookForm({ id: w._id, name: w.name ?? '', url: w.url, secret: w.secret ?? '', policy: JSON.stringify(w.statements ?? [], null, 2) })}>Edit</button>
              <button className="ghost" onClick={() => run(() => api(`/webhooks/${w._id}`, { method: 'DELETE' }), 'Webhook deleted', hooks.reload)}>Delete</button></td>
          </tr>)}</tbody></table>}
      </div>

      <div className="card" style={{ padding: 0 }}>
        <div className="spread" style={{ padding: 12 }}><div><h3>Notifications</h3><div className="muted small">A message in a chat or monitoring tool for each change that matches.</div></div>
          <button onClick={() => setSubForm({ kind: 'slack', name: '', config: {}, policy: policyFor(project.key) })}>Add notification</button></div>
        {(subs.data?.length ?? 0) === 0 ? <div className="empty">No notifications.</div> : <table>
          <thead><tr><th>Name</th><th>Where</th><th>Sent</th><th>On</th><th /></tr></thead>
          <tbody>{subs.data!.map((s) => <tr key={s._id}>
            <td><b>{s.name}</b></td><td className="small">{SUB_KINDS.find(([k]) => k === s.kind)?.[1]}</td>
            <td className="small">{s._status?.successCount ?? 0} sent{s._status?.errorCount ? `, ${s._status.errorCount} failed` : ''}</td>
            <td><Switch label="Notification on" on={s.on} onChange={(v) => run(() => api(`/integrations/${s.kind}/${s._id}`, { method: 'PATCH', body: [{ op: 'replace', path: '/on', value: v }] }), v ? 'On' : 'Off', subs.reload)} /></td>
            <td className="row"><button className="ghost" onClick={() => setDeliveries(`/integrations/${s.kind}/${s._id}/deliveries`)}>Deliveries</button>
              <button className="ghost" onClick={() => run(() => api(`/integrations/${s.kind}/${s._id}`, { method: 'DELETE' }), 'Notification deleted', subs.reload)}>Delete</button></td>
          </tr>)}</tbody></table>}
      </div>

      <div className="card" style={{ padding: 0 }}>
        <div className="spread" style={{ padding: 12 }}><div><h3>Data export</h3><div className="muted small">SDK events from <span className="dot" style={{ background: env?.color }} /> {env?.name} (evaluations, custom events, identifies, page views and clicks) as they arrive.</div></div>
          <button onClick={() => setDestForm({ kind: 'http', name: '', config: {} })}>Add destination</button></div>
        {(dests.data?.items.length ?? 0) === 0 ? <div className="empty">No destinations in this environment.</div> : <table>
          <thead><tr><th>Destination</th><th>Sent</th><th>On</th><th /></tr></thead>
          <tbody>{dests.data!.items.map((d) => <tr key={d._id}>
            <td><b>{d.name || d.kind}</b><div className="muted small">{DEST_KINDS.find(([k]) => k === d.kind)?.[1]}</div></td>
            <td className="small">{d._status.sentCount} events{d._status.lastSentAt ? `, last ${ago(d._status.lastSentAt)}` : ''}{d._status.lastError && <div className="danger-text">{d._status.lastError}</div>}</td>
            <td><Switch label="Destination on" on={d.on} onChange={(v) => run(() => api(`/destinations/${project.key}/${envKey}/${d._id}`, { method: 'PATCH', body: [{ op: 'replace', path: '/on', value: v }] }), v ? 'On' : 'Off', dests.reload)} /></td>
            <td><button className="ghost" onClick={() => run(() => api(`/destinations/${project.key}/${envKey}/${d._id}`, { method: 'DELETE' }), 'Destination deleted', dests.reload)}>Delete</button></td>
          </tr>)}</tbody></table>}
      </div>

      {hookForm && <Modal title={hookForm.id ? 'Edit webhook' : 'Add webhook'} onClose={() => setHookForm(null)} wide>
        <div className="stack">
          <div className="grid2">
            <label className="field"><span>Name</span><input value={hookForm.name} onChange={(e) => setHookForm({ ...hookForm, name: e.target.value })} /></label>
            <label className="field"><span>URL</span><input value={hookForm.url} placeholder="https://" onChange={(e) => setHookForm({ ...hookForm, url: e.target.value })} /></label>
          </div>
          <label className="field"><span>Signing secret (optional)</span><input value={hookForm.secret} onChange={(e) => setHookForm({ ...hookForm, secret: e.target.value })} /></label>
          <label className="field"><span>Which changes (policy statements; empty sends every change)</span>
            <textarea className="mono" rows={7} value={hookForm.policy} onChange={(e) => setHookForm({ ...hookForm, policy: e.target.value })} /></label>
        </div>
        <div className="modal-actions"><button onClick={() => setHookForm(null)}>Cancel</button><button className="primary" disabled={!hookForm.url} onClick={() => {
          let statements; try { statements = parsePolicy(hookForm.policy); } catch { toast('The policy is not valid JSON', true); return; }
          run(() => hookForm.id
            ? api(`/webhooks/${hookForm.id}`, { method: 'PATCH', body: [{ op: 'replace', path: '/name', value: hookForm.name }, { op: 'replace', path: '/url', value: hookForm.url },
                { op: 'replace', path: '/secret', value: hookForm.secret }, { op: 'replace', path: '/statements', value: statements }] })
            : api('/webhooks', { body: { name: hookForm.name, url: hookForm.url, secret: hookForm.secret || undefined, sign: !!hookForm.secret, on: true, statements } }),
          'Webhook saved', () => { setHookForm(null); hooks.reload(); });
        }}>Save webhook</button></div>
      </Modal>}

      {subForm && <Modal title="Add notification" onClose={() => setSubForm(null)} wide>
        <div className="stack">
          <div className="grid2">
            <label className="field"><span>Send to</span><select value={subForm.kind} onChange={(e) => setSubForm({ ...subForm, kind: e.target.value, config: {} })}>
              {SUB_KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
            <label className="field"><span>Name</span><input value={subForm.name} onChange={(e) => setSubForm({ ...subForm, name: e.target.value })} /></label>
          </div>
          <ConfigFields fields={SUB_KINDS.find(([k]) => k === subForm.kind)![2]} value={subForm.config} onChange={(config) => setSubForm({ ...subForm, config })} />
          <label className="field"><span>Which changes (policy statements)</span>
            <textarea className="mono" rows={6} value={subForm.policy} onChange={(e) => setSubForm({ ...subForm, policy: e.target.value })} /></label>
        </div>
        <div className="modal-actions"><button onClick={() => setSubForm(null)}>Cancel</button><button className="primary" disabled={!subForm.name} onClick={() => {
          let statements; try { statements = parsePolicy(subForm.policy); } catch { toast('The policy is not valid JSON', true); return; }
          const config = Object.fromEntries(Object.entries(subForm.config).filter(([, v]) => v));
          run(() => api(`/integrations/${subForm.kind}`, { body: { name: subForm.name, config, statements, on: true } }), 'Notification added', () => { setSubForm(null); subs.reload(); });
        }}>Add notification</button></div>
      </Modal>}

      {destForm && <Modal title={`Add destination in ${env?.name}`} onClose={() => setDestForm(null)} wide>
        <div className="stack">
          <div className="grid2">
            <label className="field"><span>Kind</span><select value={destForm.kind} onChange={(e) => setDestForm({ ...destForm, kind: e.target.value, config: {} })}>
              {DEST_KINDS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
            <label className="field"><span>Name</span><input value={destForm.name} onChange={(e) => setDestForm({ ...destForm, name: e.target.value })} /></label>
          </div>
          <ConfigFields fields={DEST_KINDS.find(([k]) => k === destForm.kind)![2]} value={destForm.config} onChange={(config) => setDestForm({ ...destForm, config })} />
        </div>
        <div className="modal-actions"><button onClick={() => setDestForm(null)}>Cancel</button><button className="primary" onClick={() => {
          const config = Object.fromEntries(Object.entries(destForm.config).filter(([, v]) => v));
          run(() => api(`/destinations/${project.key}/${envKey}`, { body: { kind: destForm.kind, name: destForm.name, config, on: true } }), 'Destination added', () => { setDestForm(null); dests.reload(); });
        }}>Add destination</button></div>
      </Modal>}

      {deliveries && <Deliveries path={deliveries} onClose={() => setDeliveries(null)} />}
    </div>
  );
}

interface Trigger { _id: string; enabled: boolean; _integrationKey: string; instructions: { kind: string }[]; _triggerCount: number; _lastTriggeredAt?: number; triggerURL?: string }

/** The Triggers tab on a flag: secret URLs that turn the flag on or off. */
export function FlagTriggers({ project, flagKey, envKey, envName, canEdit }: { project: string; flagKey: string; envKey: string; envName: string; canEdit: boolean }) {
  const toast = useToast();
  const path = `/flags/${project}/${flagKey}/triggers/${envKey}`;
  const list = useAsync(() => api<{ items: Trigger[] }>(path), [path]);
  const [shown, setShown] = useState<string | null>(null);
  const act = async (fn: () => Promise<Trigger>, ok: string) => {
    try { const t = await fn(); if (t?.triggerURL) setShown(t.triggerURL); toast(ok); list.reload(); } catch (x: any) { toast(x.message, true); }
  };
  return (
    <div className="stack">
      <div className="spread"><div className="muted">A trigger is a secret URL that turns this flag on or off in {envName} when a monitoring tool calls it.</div>
        {canEdit && <div className="row">
          <button onClick={() => act(() => api(path, { body: { integrationKey: 'generic-trigger', instructions: [{ kind: 'turnFlagOff' }] } }), 'Trigger added')}>Add "turn off" trigger</button>
          <button onClick={() => act(() => api(path, { body: { integrationKey: 'generic-trigger', instructions: [{ kind: 'turnFlagOn' }] } }), 'Trigger added')}>Add "turn on" trigger</button></div>}</div>
      {shown && <div className="card stack"><b>Copy this URL now. It is shown only once.</b><CopyBox value={shown} secret /><div className="muted small">Call it with POST, for example: <span className="mono">curl -X POST &lt;url&gt;</span></div></div>}
      <div className="card" style={{ padding: 0 }}>
        {(list.data?.items.length ?? 0) === 0 ? <div className="empty">No triggers in {envName}.</div> : <table>
          <thead><tr><th>Action</th><th>Calls</th><th>On</th><th /></tr></thead>
          <tbody>{list.data!.items.map((t) => <tr key={t._id}>
            <td>{t.instructions[0]?.kind === 'turnFlagOn' ? 'Turn the flag on' : 'Turn the flag off'}<div className="muted small">{t._integrationKey}</div></td>
            <td className="small">{t._triggerCount}{t._lastTriggeredAt ? `, last ${ago(t._lastTriggeredAt)}` : ''}</td>
            <td><Switch label="Trigger on" on={t.enabled} disabled={!canEdit} onChange={(v) => act(() => api(`${path}/${t._id}`, { method: 'PATCH', body: { instructions: [{ kind: v ? 'enableTrigger' : 'disableTrigger' }] } }), v ? 'Trigger on' : 'Trigger off')} /></td>
            <td className="row">{canEdit && <><button className="ghost" onClick={() => act(() => api(`${path}/${t._id}`, { method: 'PATCH', body: { instructions: [{ kind: 'cycleTriggerUrl' }] } }), 'New URL made; the old one no longer works')}>New URL</button>
              <button className="ghost" onClick={() => act(() => api(`${path}/${t._id}`, { method: 'DELETE' }), 'Trigger deleted')}>Delete</button></>}</td>
          </tr>)}</tbody></table>}
      </div>
    </div>
  );
}
