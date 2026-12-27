import { useState } from 'react';
import { ago, api, fmtDate } from '../api';
import { PageProps } from '../nav';
import { CopyBox, Modal, useAsync, useToast } from '../ui';

export function TeamPage({ user }: PageProps) {
  const toast = useToast();
  const members = useAsync(() => api<{ items: any[] }>('/members'), []);
  const tokens = useAsync(() => api<{ items: any[] }>('/tokens'), []);
  const [invite, setInvite] = useState(false);
  const [form, setForm] = useState({ email: '', name: '', role: 'writer' });
  const [secret, setSecret] = useState<{ title: string; value: string; note: string } | null>(null);
  const [tokenForm, setTokenForm] = useState({ name: '', role: user.role });
  const isAdmin = user.role === 'admin';
  const run = async (fn: () => Promise<unknown>, ok: string) => { try { await fn(); toast(ok); members.reload(); tokens.reload(); } catch (x: any) { toast(x.message, true); } };

  return (
    <div className="stack">
      <div><h1>Team and API</h1><div className="muted">People who can sign in, and tokens for the REST API.</div></div>
      <div className="card stack">
        <div className="spread"><h2 style={{ margin: 0 }}>Members</h2>{isAdmin && <button className="primary" onClick={() => setInvite(true)}>Add member</button>}</div>
        <table><thead><tr><th>Person</th><th>Role</th><th>Added</th><th /></tr></thead>
          <tbody>{(members.data?.items ?? []).map((m) => (
            <tr key={m._id}>
              <td><b>{m.name}</b><div className="muted small">{m.email}</div></td>
              <td>{isAdmin && m._id !== user.id
                ? <select value={m.role} aria-label={`Role for ${m.email}`} onChange={(e) => run(() => api(`/members/${m._id}`, { method: 'PATCH', body: { role: e.target.value } }), 'Role changed')}>
                    <option value="admin">admin</option><option value="writer">writer</option><option value="reader">reader</option></select>
                : m.role}</td>
              <td className="small muted">{fmtDate(m.creationDate)}</td>
              <td>{isAdmin && m._id !== user.id && <button className="ghost" onClick={() => confirm(`Remove ${m.email}?`) && run(() => api(`/members/${m._id}`, { method: 'DELETE' }), 'Member removed')}>Remove</button>}</td>
            </tr>
          ))}</tbody></table>
        <p className="muted small">Admins manage everything. Writers change flags and segments. Readers only look.</p>
      </div>

      <div className="card stack">
        <h2>API access tokens</h2>
        <form className="row wrap" onSubmit={async (e) => {
          e.preventDefault();
          try { const t = await api('/tokens', { body: tokenForm }); setSecret({ title: `Token “${t.name}”`, value: t.token, note: 'Send it as the Authorization header. It is shown only once.' }); setTokenForm({ name: '', role: user.role }); tokens.reload(); }
          catch (x: any) { toast(x.message, true); }
        }}>
          <input placeholder="Token name, e.g. CI pipeline" value={tokenForm.name} onChange={(e) => setTokenForm({ ...tokenForm, name: e.target.value })} required />
          <select value={tokenForm.role} onChange={(e) => setTokenForm({ ...tokenForm, role: e.target.value as any })} aria-label="Token role">
            {['reader', 'writer', 'admin'].filter((r) => ['reader', 'writer', 'admin'].indexOf(r) <= ['reader', 'writer', 'admin'].indexOf(user.role)).map((r) => <option key={r}>{r}</option>)}
          </select>
          <button className="primary">Create token</button>
        </form>
        {(tokens.data?.items.length ?? 0) > 0 && <table><thead><tr><th>Name</th><th>Role</th><th>Owner</th><th>Last used</th><th /></tr></thead>
          <tbody>{tokens.data!.items.map((t) => (
            <tr key={t._id}><td><b>{t.name}</b> <span className="mono muted small">…{t.hint}</span></td><td>{t.role}</td><td className="small">{t.owner}</td>
              <td className="small muted">{t.lastUsed ? ago(t.lastUsed) : 'never'}</td>
              <td><button className="ghost" onClick={() => confirm(`Delete token ${t.name}?`) && run(() => api(`/tokens/${t._id}`, { method: 'DELETE' }), 'Token deleted')}>Delete</button></td></tr>
          ))}</tbody></table>}
        <details><summary className="small">Using the REST API</summary>
          <pre className="json">{`curl -H "Authorization: api-…" ${location.origin}/api/v2/flags/PROJECT

# Turn a flag on with a semantic patch
curl -X PATCH -H "Authorization: api-…" \\
  -H "Content-Type: application/json; domain-model=launchdarkly.semanticpatch" \\
  -d '{"environmentKey":"production","instructions":[{"kind":"turnFlagOn"}]}' \\
  ${location.origin}/api/v2/flags/PROJECT/FLAG`}</pre>
        </details>
      </div>

      {invite && (
        <Modal title="Add member" onClose={() => setInvite(false)}>
          <form className="stack" onSubmit={async (e) => {
            e.preventDefault();
            try { const r = await api('/members', { body: form }); setInvite(false); setForm({ email: '', name: '', role: 'writer' }); members.reload();
              setSecret({ title: `Temporary password for ${r.email}`, value: r.temporaryPassword, note: 'Send it to them privately. They can change it under their account after signing in. No email is sent.' }); }
            catch (x: any) { toast(x.message, true); }
          }}>
            <label className="field"><span>Email</span><input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} required autoFocus /></label>
            <label className="field"><span>Name</span><input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
            <label className="field"><span>Role</span><select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}><option>admin</option><option>writer</option><option>reader</option></select></label>
            <div className="modal-actions"><button type="button" onClick={() => setInvite(false)}>Cancel</button><button className="primary">Add member</button></div>
          </form>
        </Modal>
      )}
      {secret && (
        <Modal title={secret.title} onClose={() => setSecret(null)}>
          <p>{secret.note}</p><CopyBox value={secret.value} secret />
          <div className="modal-actions"><button className="primary" onClick={() => setSecret(null)}>Done</button></div>
        </Modal>
      )}
    </div>
  );
}
