import { useMemo, useState } from 'react';
import { ago, api, FlagKind, FlagSummary, fmtValue, Variation } from '../api';
import { canWrite, go, PageProps } from '../nav';
import { Modal, Switch, useAsync, useToast, VarBadge } from '../ui';

function NewFlag({ project, onClose, onCreated }: { project: string; onClose: () => void; onCreated: (k: string) => void }) {
  const toast = useToast();
  const [name, setName] = useState('');
  const [key, setKey] = useState('');
  const [description, setDescription] = useState('');
  const [kind, setKind] = useState<FlagKind>('boolean');
  const [vars, setVars] = useState<string[]>(['', '']);
  const [tags, setTags] = useState('');
  const [temporary, setTemporary] = useState(true);
  const [clientSide, setClientSide] = useState(false);
  const [mobile, setMobile] = useState(true);
  const [busy, setBusy] = useState(false);
  const autoKey = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

  const parse = (s: string): unknown => {
    if (kind === 'number') return Number(s);
    if (kind === 'json') return JSON.parse(s);
    return s;
  };
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    let variations: Variation[] | undefined;
    try {
      variations = kind === 'boolean' ? undefined : vars.map((v) => ({ value: parse(v) }));
    } catch { toast('Each JSON variation must be valid JSON', true); return; }
    setBusy(true);
    try {
      const f = await api(`/flags/${project}`, { body: {
        key: key || autoKey, name, description, kind, variations, temporary,
        tags: tags.split(',').map((t) => t.trim()).filter(Boolean),
        clientSideAvailability: { usingEnvironmentId: clientSide, usingMobileKey: mobile },
      } });
      onCreated(f.key);
    } catch (x: any) { toast(x.message, true); } finally { setBusy(false); }
  };
  return (
    <Modal title="New flag" onClose={onClose} wide>
      <form className="stack" onSubmit={submit}>
        <div className="grid2">
          <label className="field"><span>Name</span><input autoFocus value={name} onChange={(e) => setName(e.target.value)} required /></label>
          <label className="field"><span>Key (what your code passes to the SDK)</span><input className="mono" value={key || autoKey} onChange={(e) => setKey(e.target.value)} required /></label>
        </div>
        <label className="field"><span>Description</span><input value={description} onChange={(e) => setDescription(e.target.value)} /></label>
        <div className="grid2">
          <label className="field"><span>Type</span>
            <select value={kind} onChange={(e) => setKind(e.target.value as FlagKind)}>
              <option value="boolean">Boolean (true / false)</option><option value="string">String</option>
              <option value="number">Number</option><option value="json">JSON</option>
            </select>
          </label>
          <label className="field"><span>Tags (comma separated)</span><input value={tags} onChange={(e) => setTags(e.target.value)} /></label>
        </div>
        {kind !== 'boolean' && (
          <div className="stack">
            <b>Variations</b>
            {vars.map((v, i) => (
              <div className="row" key={i}>
                <VarBadge i={i} />
                <input className="grow mono" value={v} placeholder={kind === 'json' ? '{"enabled": true}' : `Variation ${i + 1}`}
                  onChange={(e) => setVars(vars.map((x, j) => (j === i ? e.target.value : x)))} required />
                {vars.length > 1 && <button type="button" className="ghost" aria-label="Remove variation" onClick={() => setVars(vars.filter((_, j) => j !== i))}>✕</button>}
              </div>
            ))}
            <div><button type="button" onClick={() => setVars([...vars, ''])}>Add variation</button></div>
            <p className="muted small">New flags serve variation 1 when on and the last variation when off. Change that per environment afterwards.</p>
          </div>
        )}
        <div className="row wrap">
          <label className="row"><input type="checkbox" checked={temporary} onChange={(e) => setTemporary(e.target.checked)} /> Temporary (remove from code later)</label>
          <label className="row"><input type="checkbox" checked={clientSide} onChange={(e) => setClientSide(e.target.checked)} /> Available to browser SDKs</label>
          <label className="row"><input type="checkbox" checked={mobile} onChange={(e) => setMobile(e.target.checked)} /> Available to mobile SDKs</label>
        </div>
        <div className="modal-actions"><button type="button" onClick={onClose}>Cancel</button><button className="primary" disabled={busy}>Create flag</button></div>
      </form>
    </Modal>
  );
}

export function FlagsPage({ project, envKey, user }: PageProps) {
  const toast = useToast();
  const flags = useAsync(() => api<{ items: FlagSummary[] }>(`/flags/${project.key}`), [project.key]);
  const [q, setQ] = useState('');
  const [showArchived, setShowArchived] = useState(false);
  const [creating, setCreating] = useState(false);
  const env = project.environments.find((e) => e.key === envKey);
  const list = useMemo(() => (flags.data?.items ?? []).filter((f) =>
    f.archived === showArchived && (!q || `${f.key} ${f.name} ${f.tags.join(' ')}`.toLowerCase().includes(q.toLowerCase()))), [flags.data, q, showArchived]);

  const toggle = async (f: FlagSummary, on: boolean) => {
    try {
      await api(`/flags/${project.key}/${f.key}/environments/${envKey}/toggle`, { body: { on } });
      toast(`${f.name} turned ${on ? 'on' : 'off'} in ${env?.name}`);
      flags.reload();
    } catch (x: any) { toast(x.message, true); }
  };

  return (
    <div>
      <div className="spread">
        <div><h1>Flags</h1><div className="muted">{project.name} · <span className="dot" style={{ background: env?.color }} /> {env?.name}</div></div>
        {canWrite(user) && <button className="primary" onClick={() => setCreating(true)}>New flag</button>}
      </div>
      <div className="row" style={{ margin: '16px 0' }}>
        <input className="grow" placeholder="Search by key, name or tag" value={q} onChange={(e) => setQ(e.target.value)} />
        <label className="row small"><input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} /> Archived</label>
      </div>
      <div className="card" style={{ padding: 0 }}>
        {flags.error && <div className="empty danger-text">{flags.error}</div>}
        {!flags.error && list.length === 0 && !flags.loading && <div className="empty">{q ? 'No flags match.' : showArchived ? 'No archived flags.' : 'No flags yet. Create one to get started.'}</div>}
        {list.length > 0 && (
          <table>
            <thead><tr><th>Flag</th><th>Type</th><th>Targeting</th><th>Changed</th><th style={{ width: 70 }}>{env?.name}</th></tr></thead>
            <tbody>
              {list.map((f) => {
                const s = f.environments[envKey];
                return (
                  <tr key={f.key} className="clickable" onClick={() => go(`/projects/${project.key}/flags/${f.key}`)}>
                    <td><div style={{ fontWeight: 600 }}>{f.name}</div><div className="mono muted">{f.key}</div>
                      <div>{f.tags.map((t) => <span className="tag" key={t}>{t}</span>)}</div></td>
                    <td className="small">{f.kind}<div className="muted">{f.variations.slice(0, 3).map((v) => fmtValue(v.value)).join(' · ')}{f.variations.length > 3 ? ' …' : ''}</div></td>
                    <td className="small muted">{s ? `${s.rules} rule${s.rules === 1 ? '' : 's'}, ${s.targets} target${s.targets === 1 ? '' : 's'}` : '—'}</td>
                    <td className="small muted">{s ? ago(s.lastModified) : ''}</td>
                    <td>{s && !f.archived && <Switch label={`Turn ${f.key} ${s.on ? 'off' : 'on'}`} on={s.on} disabled={!canWrite(user)} onChange={(v) => toggle(f, v)} />}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
      {creating && <NewFlag project={project.key} onClose={() => setCreating(false)} onCreated={(k) => { setCreating(false); go(`/projects/${project.key}/flags/${k}`); }} />}
    </div>
  );
}
