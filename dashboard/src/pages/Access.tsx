import { useState } from 'react';
import { ago, api } from '../api';
import { PageProps } from '../nav';
import { Modal, useAsync, useToast } from '../ui';

interface Role { key: string; name: string; description: string; policy: any[]; basePermissions: string }
interface Team { key: string; name: string; description: string; roles: { items: { key: string }[] }; members: { totalCount: number } }
interface Member { _id: string; email: string; name: string; role: string; customRoles: string[] }

const EXAMPLE = JSON.stringify([{ effect: 'allow', actions: ['updateOn'], resources: ['proj/*:env/production:flag/*'] }], null, 2);

function RoleEditor({ role, onClose, onSaved }: { role: Role | null; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const [name, setName] = useState(role?.name ?? '');
  const [description, setDescription] = useState(role?.description ?? '');
  const [policy, setPolicy] = useState(role ? JSON.stringify(role.policy, null, 2) : EXAMPLE);
  const save = async () => {
    let parsed;
    try { parsed = JSON.parse(policy); } catch { toast('The policy is not valid JSON', true); return; }
    try {
      if (role) await api(`/roles/${role.key}`, { method: 'PATCH', body: { name, description, policy: parsed } });
      else await api('/roles', { body: { key: name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''), name, description, policy: parsed } });
      toast('Role saved'); onSaved();
    } catch (x: any) { toast(x.message, true); }
  };
  return (
    <Modal title={role ? `Role: ${role.name}` : 'New custom role'} onClose={onClose} wide>
      <div className="stack">
        <div className="grid2">
          <label className="field"><span>Name</span><input value={name} onChange={(e) => setName(e.target.value)} autoFocus /></label>
          <label className="field"><span>Description</span><input value={description} onChange={(e) => setDescription(e.target.value)} /></label>
        </div>
        <label className="field"><span>Policy (LaunchDarkly's policy language: effect, actions, resources)</span>
          <textarea className="mono" rows={12} value={policy} onChange={(e) => setPolicy(e.target.value)} /></label>
        <p className="muted small">Resources look like <span className="mono">proj/shop:env/production:flag/*</span>; add <span className="mono">;tag</span> to match tags. Actions include updateOn, updateRules, updateTargets, updateFallthrough, createFlag, deleteFlag, reviewApprovalRequest and applyApprovalRequest. A deny always wins.</p>
      </div>
      <div className="modal-actions"><button onClick={onClose}>Cancel</button><button className="primary" disabled={!name} onClick={save}>Save role</button></div>
    </Modal>
  );
}

export function AccessPage({ user }: PageProps) {
  const toast = useToast();
  const roles = useAsync(() => api<{ items: Role[] }>('/roles'), []);
  const teams = useAsync(() => api<{ items: Team[] }>('/teams'), []);
  const members = useAsync(() => api<{ items: Member[] }>('/members'), []);
  const [editing, setEditing] = useState<Role | null | 'new'>(null);
  const [teamForm, setTeamForm] = useState<{ name: string } | null>(null);
  const admin = user.role === 'admin';
  const run = async (fn: () => Promise<any>, ok: string, reload: () => void) => { try { await fn(); toast(ok); reload(); } catch (x: any) { toast(x.message, true); } };
  return (
    <div className="stack">
      <div><h1>Roles and teams</h1><div className="muted">Custom roles give people exactly the access they need, alone or through a team.</div></div>
      <div className="card" style={{ padding: 0 }}>
        <div className="spread" style={{ padding: 12 }}><h3>Custom roles</h3>{admin && <button className="primary" onClick={() => setEditing('new')}>New role</button>}</div>
        {(roles.data?.items.length ?? 0) === 0 ? <div className="empty">No custom roles yet.</div> : <table>
          <thead><tr><th>Role</th><th>Statements</th><th /></tr></thead>
          <tbody>{roles.data!.items.map((r) => <tr key={r.key} className="clickable" onClick={() => admin && setEditing(r)}>
            <td><b>{r.name}</b><div className="mono muted small">{r.key}</div><div className="muted small">{r.description}</div></td>
            <td className="small">{r.policy.length}</td>
            <td>{admin && <button className="ghost" onClick={(e) => { e.stopPropagation(); run(() => api(`/roles/${r.key}`, { method: 'DELETE' }), 'Role deleted', roles.reload); }}>Delete</button>}</td>
          </tr>)}</tbody></table>}
      </div>
      <div className="card" style={{ padding: 0 }}>
        <div className="spread" style={{ padding: 12 }}><h3>Teams</h3>{admin && <button onClick={() => setTeamForm({ name: '' })}>New team</button>}</div>
        {(teams.data?.items.length ?? 0) === 0 ? <div className="empty">No teams yet.</div> : <table>
          <thead><tr><th>Team</th><th>Members</th><th>Roles</th></tr></thead>
          <tbody>{teams.data!.items.map((t) => <tr key={t.key}><td><b>{t.name}</b><div className="mono muted small">{t.key}</div></td><td>{t.members.totalCount}</td>
            <td className="row wrap">{(roles.data?.items ?? []).map((r) => {
              const has = t.roles.items.some((x) => x.key === r.key);
              return <label key={r.key} className="row small"><input type="checkbox" disabled={!admin} checked={has}
                onChange={() => run(() => api(`/teams/${t.key}`, { method: 'PATCH', body: { instructions: [{ kind: has ? 'removeCustomRoles' : 'addCustomRoles', values: [r.key] }] } }), 'Team updated', teams.reload)} />{r.name}</label>;
            })}</td></tr>)}</tbody></table>}
      </div>
      <div className="card" style={{ padding: 0 }}>
        <div style={{ padding: 12 }}><h3>Members' roles</h3></div>
        <table><thead><tr><th>Member</th><th>Built-in role</th><th>Custom roles</th><th>Teams</th></tr></thead>
          <tbody>{(members.data?.items ?? []).map((m) => <tr key={m._id}><td>{m.name}<div className="muted small">{m.email}</div></td><td className="small">{m.role}</td>
            <td className="row wrap">{(roles.data?.items ?? []).map((r) => {
              const has = m.customRoles.includes(r.key);
              return <label key={r.key} className="row small"><input type="checkbox" disabled={!admin} checked={has}
                onChange={() => run(() => api(`/members/${m._id}`, { method: 'PATCH', body: [{ op: 'replace', path: '/customRoles', value: has ? m.customRoles.filter((k) => k !== r.key) : [...m.customRoles, r.key] }] }), 'Roles updated', members.reload)} />{r.name}</label>;
            })}</td>
            <td className="row wrap">{(teams.data?.items ?? []).map((t) => <button key={t.key} className="ghost small" disabled={!admin}
              onClick={() => run(() => api(`/teams/${t.key}`, { method: 'PATCH', body: { instructions: [{ kind: 'addMembers', values: [m._id] }] } }), `Added to ${t.name}`, teams.reload)}>+ {t.name}</button>)}</td>
          </tr>)}</tbody></table>
      </div>
      {editing && <RoleEditor role={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); roles.reload(); }} />}
      {teamForm && <Modal title="New team" onClose={() => setTeamForm(null)}>
        <label className="field"><span>Name</span><input autoFocus value={teamForm.name} onChange={(e) => setTeamForm({ name: e.target.value })} /></label>
        <div className="modal-actions"><button onClick={() => setTeamForm(null)}>Cancel</button><button className="primary" disabled={!teamForm.name}
          onClick={() => run(() => api('/teams', { body: { key: teamForm.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''), name: teamForm.name } }), 'Team created', () => { setTeamForm(null); teams.reload(); })}>Create team</button></div>
      </Modal>}
    </div>
  );
}

interface Approval { _id: string; flagKey: string; description: string; requestorName: string; reviewStatus: string; status: string; creationDate: number; allReviews: { kind: string; memberName: string; comment: string }[]; instructions: any[]; config?: any }

export function ApprovalsPage({ project, envKey, user }: PageProps) {
  const toast = useToast();
  const list = useAsync(() => api<{ items: Approval[] }>(`/projects/${project.key}/environments/${envKey}/approval-requests`), [project.key, envKey]);
  const env = project.environments.find((e) => e.key === envKey);
  const act = async (a: Approval, path: string, payload: any, ok: string) => {
    try { await api(`/projects/${project.key}/flags/${a.flagKey}/environments/${envKey}/approval-requests/${a._id}${path}`, { body: payload }); toast(ok); list.reload(); }
    catch (x: any) { toast(x.message, true); }
  };
  return (
    <div className="stack">
      <div><h1>Approvals</h1><div className="muted">Change requests in <span className="dot" style={{ background: env?.color }} /> {env?.name}{env?.approvalSettings?.required ? `, which needs ${env.approvalSettings.minNumApprovals} approval${env.approvalSettings.minNumApprovals > 1 ? 's' : ''} per change` : ''}.</div></div>
      <div className="card" style={{ padding: 0 }}>
        {(list.data?.items.length ?? 0) === 0 ? <div className="empty">No change requests in this environment.</div> : <table>
          <thead><tr><th>Change</th><th>Status</th><th>Reviews</th><th /></tr></thead>
          <tbody>{list.data!.items.map((a) => <tr key={a._id}>
            <td><b className="mono">{a.flagKey}</b><div>{a.description}</div><div className="muted small">{a.requestorName}, {ago(a.creationDate)}</div>
              <details><summary className="small">What changes</summary><pre className="json">{JSON.stringify(a.instructions.length ? a.instructions : a.config, null, 2)}</pre></details></td>
            <td><span className={`pill ${a.reviewStatus === 'approved' ? 'on' : 'off'}`}>{a.status === 'completed' ? 'Applied' : a.status === 'failed' ? 'Failed' : a.reviewStatus}</span></td>
            <td className="small">{a.allReviews.map((r, i) => <div key={i}>{r.memberName}: {r.kind}{r.comment ? `, "${r.comment}"` : ''}</div>)}</td>
            <td className="row wrap">{a.status === 'pending' && user.role !== 'reader' && <>
              <button onClick={() => act(a, '/reviews', { kind: 'approve' }, 'Approved')}>Approve</button>
              <button onClick={() => act(a, '/reviews', { kind: 'decline' }, 'Declined')}>Decline</button>
              {a.reviewStatus === 'approved' && <button className="primary" onClick={() => act(a, '/apply', {}, 'Applied. Connected SDKs have the change.')}>Apply</button>}
            </>}</td>
          </tr>)}</tbody></table>}
      </div>
    </div>
  );
}
