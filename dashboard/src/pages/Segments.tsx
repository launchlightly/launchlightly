import { useEffect, useState } from 'react';
import { ago, api, Clause, OPERATORS, Segment } from '../api';
import { canWrite, PageProps } from '../nav';
import { ListInput, Modal, useAsync, useToast } from '../ui';

type Rule = Segment['rules'][number];
const blankClause = (): Clause => ({ contextKind: 'user', attribute: 'key', op: 'in', values: [] });

/** Members of a big segment: upload a file, add or remove keys, look one up, download. */
function BigMembers({ project, envKey, segment, readOnly, onChanged }: { project: string; envKey: string; segment: Segment; readOnly: boolean; onChanged: () => void }) {
  const toast = useToast();
  const base = `/segments/${project}/${envKey}/${segment.key}`;
  const [counts, setCounts] = useState({ included: segment.memberCount ?? 0 });
  const [keys, setKeys] = useState<string[]>([]);
  const [lookup, setLookup] = useState('');
  const [found, setFound] = useState<string>('');
  const [mode, setMode] = useState<'merge' | 'replace'>('merge');
  const [busy, setBusy] = useState(false);
  const sample = useAsync(() => api<{ items: string[]; totalCount: number }>(`${base}/contexts?limit=20`), [base, counts]);
  const run = async (fn: () => Promise<any>, ok: string) => {
    setBusy(true);
    try { const r = await fn(); setCounts({ included: (r?.included ?? 0) + (r?.excluded ?? 0) }); toast(ok); onChanged(); }
    catch (x: any) { toast(x.message, true); } finally { setBusy(false); }
  };
  const upload = (file: File) => run(async () => api(`${base}/imports`, { body: { csv: await file.text(), mode } }),
    mode === 'replace' ? 'Members replaced. Flags using this segment update live.' : 'Members added. Flags using this segment update live.');
  const change = (op: 'add' | 'remove', excluded = false) => run(() => api(`${base}/contexts`, { body: { [excluded ? 'excluded' : 'included']: { [op]: keys } } }),
    op === 'add' ? 'Keys added' : 'Keys removed');
  return (
    <div className="card stack">
      <div className="spread">
        <div><h3>Members</h3><div className="muted small">{segment.unboundedContextKind ?? 'user'} keys · {sample.data?.totalCount ?? counts.included} included</div></div>
        <a className="button ghost" href={`/api/v2${base}/export`} download>Download CSV</a>
      </div>
      {!readOnly && <>
        <div className="row wrap">
          <label className="field"><span>Upload a CSV (first column is the key)</span>
            <input type="file" accept=".csv,text/csv,text/plain" disabled={busy} onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])} /></label>
          <label className="field"><span>Mode</span>
            <select value={mode} onChange={(e) => setMode(e.target.value as any)}><option value="merge">Add to current members</option><option value="replace">Replace every member</option></select></label>
        </div>
        <label className="field"><span>Keys to add or remove</span><ListInput value={keys} onChange={setKeys} placeholder="key-1, key-2" /></label>
        <div className="row wrap">
          <button disabled={busy || !keys.length} onClick={() => change('add')}>Include</button>
          <button disabled={busy || !keys.length} onClick={() => change('add', true)}>Exclude</button>
          <button disabled={busy || !keys.length} onClick={() => change('remove')}>Remove from included</button>
          <button disabled={busy || !keys.length} onClick={() => change('remove', true)}>Remove from excluded</button>
        </div>
      </>}
      <div className="row">
        <input placeholder="Check a key" value={lookup} onChange={(e) => setLookup(e.target.value)} />
        <button disabled={!lookup} onClick={async () => {
          const m = await api<{ included: boolean; excluded: boolean }>(`${base}/contexts/${encodeURIComponent(lookup)}`);
          setFound(m.included ? `${lookup} is included` : m.excluded ? `${lookup} is excluded` : `${lookup} is not listed`);
        }}>Check</button>
        {found && <span className="small">{found}</span>}
      </div>
      {(sample.data?.items.length ?? 0) > 0 && <div className="muted small mono">First keys: {sample.data!.items.join(', ')}{(sample.data!.totalCount > 20) ? ', …' : ''}</div>}
    </div>
  );
}

function SegmentEditor({ project, envKey, segment, onClose, onSaved, readOnly }: {
  project: string; envKey: string; segment: Segment | null; onClose: () => void; onSaved: () => void; readOnly: boolean;
}) {
  const toast = useToast();
  const [key, setKey] = useState(segment?.key ?? '');
  const [name, setName] = useState(segment?.name ?? '');
  const [description, setDescription] = useState(segment?.description ?? '');
  const [included, setIncluded] = useState<string[]>(segment?.included ?? []);
  const [excluded, setExcluded] = useState<string[]>(segment?.excluded ?? []);
  const [rules, setRules] = useState<Rule[]>(segment?.rules ?? []);
  const [busy, setBusy] = useState(false);
  const [unbounded, setUnbounded] = useState(segment?.unbounded ?? false);
  const [kind, setKind] = useState(segment?.unboundedContextKind ?? 'user');
  const autoKey = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

  const save = async () => {
    setBusy(true);
    try {
      await api(`/segments/${project}/${envKey}/${segment?.key ?? (key || autoKey)}`, { method: 'PUT', body: {
        name, description, included, excluded, rules, version: segment?.version, unbounded, unboundedContextKind: kind,
      } });
      toast('Segment saved. Flags using it update live.');
      onSaved();
    } catch (x: any) { toast(x.message, true); } finally { setBusy(false); }
  };
  const setRule = (i: number, r: Rule) => setRules(rules.map((x, j) => (j === i ? r : x)));

  return (
    <Modal title={segment ? `Segment: ${segment.name}` : 'New segment'} onClose={onClose} wide>
      <fieldset disabled={readOnly} className="stack" style={{ border: 0, padding: 0, margin: 0 }}>
        <div className="grid2">
          <label className="field"><span>Name</span><input value={name} onChange={(e) => setName(e.target.value)} autoFocus /></label>
          <label className="field"><span>Key</span><input className="mono" value={segment?.key ?? (key || autoKey)} disabled={!!segment} onChange={(e) => setKey(e.target.value)} /></label>
        </div>
        <label className="field"><span>Description</span><input value={description} onChange={(e) => setDescription(e.target.value)} /></label>
        {!segment && <div className="row wrap">
          <label className="row small"><input type="checkbox" checked={unbounded} onChange={(e) => setUnbounded(e.target.checked)} />
            Big segment: members come from a file or the API (up to tens of thousands of keys)</label>
          {unbounded && <label className="row small">Context kind <input value={kind} onChange={(e) => setKind(e.target.value)} style={{ width: 140 }} /></label>}
        </div>}
        {!unbounded && <div className="grid2">
          <label className="field"><span>Always included (user keys)</span><ListInput value={included} onChange={setIncluded} rows={3} placeholder="user-1, user-2" /></label>
          <label className="field"><span>Always excluded (user keys)</span><ListInput value={excluded} onChange={setExcluded} rows={3} /></label>
        </div>}
        {segment?.unbounded && <BigMembers project={project} envKey={envKey} segment={segment} readOnly={readOnly} onChanged={() => {}} />}
        {!segment && unbounded && <p className="muted small">Save the segment, then open it to upload members.</p>}
        <div>
          <div className="section-title"><h3>Rules</h3>
            <button type="button" className="link small" onClick={() => setRules([...rules, { id: crypto.randomUUID(), clauses: [blankClause()] }])}>+ Add rule</button></div>
          {rules.length === 0 && <p className="muted small">No rules. Contexts not listed above are not in the segment.</p>}
          {rules.map((r, i) => (
            <div className="rule" key={r.id}>
              <div className="clause">
                {r.clauses.map((cl, ci) => {
                  const numeric = OPERATORS.find((o) => o.op === cl.op)?.numeric;
                  const upd = (nc: Clause) => setRule(i, { ...r, clauses: r.clauses.map((x, k) => (k === ci ? nc : x)) });
                  return [
                    ci > 0 && <div className="and" key={`a${ci}`}>AND</div>,
                    <input key={`k${ci}`} aria-label="Context kind" value={cl.contextKind ?? 'user'} onChange={(e) => upd({ ...cl, contextKind: e.target.value })} />,
                    <input key={`t${ci}`} aria-label="Attribute" value={cl.attribute} onChange={(e) => upd({ ...cl, attribute: e.target.value })} />,
                    <select key={`o${ci}`} aria-label="Operator" value={cl.op} onChange={(e) => upd({ ...cl, op: e.target.value })}>
                      {OPERATORS.filter((o) => o.op !== 'segmentMatch').map((o) => <option key={o.op} value={o.op}>{o.label}</option>)}
                    </select>,
                    <ListInput key={`v${ci}`} rows={1} value={cl.values.map(String)} onChange={(vs) => upd({ ...cl, values: numeric ? vs.map(Number) : vs })} placeholder="values" />,
                    <label key={`n${ci}`} className="row small"><input type="checkbox" checked={!!cl.negate} onChange={(e) => upd({ ...cl, negate: e.target.checked })} /> not</label>,
                    <button key={`x${ci}`} className="ghost" type="button" aria-label="Remove condition" onClick={() => setRule(i, { ...r, clauses: r.clauses.filter((_, k) => k !== ci) })}>✕</button>,
                  ];
                })}
              </div>
              <div className="row wrap small">
                <button type="button" className="link" onClick={() => setRule(i, { ...r, clauses: [...r.clauses, blankClause()] })}>+ Add condition</button>
                <label className="row"><input type="checkbox" checked={r.weight !== undefined && r.weight !== null}
                  onChange={(e) => setRule(i, e.target.checked ? { ...r, weight: 50000, bucketBy: 'key' } : { id: r.id, clauses: r.clauses })} /> Only a percentage of matches</label>
                {r.weight !== undefined && r.weight !== null && <label className="row"><input type="number" min={0} max={100} style={{ width: 80 }} value={r.weight / 1000}
                  onChange={(e) => setRule(i, { ...r, weight: Math.round(Number(e.target.value) * 1000) })} />%</label>}
                <button type="button" className="ghost" onClick={() => setRules(rules.filter((_, j) => j !== i))}>Delete rule</button>
              </div>
            </div>
          ))}
        </div>
      </fieldset>
      <div className="modal-actions">
        <button onClick={onClose}>Close</button>
        {!readOnly && <button className="primary" disabled={busy || !name} onClick={save}>Save segment</button>}
      </div>
    </Modal>
  );
}

export function SegmentsPage({ project, envKey, user }: PageProps) {
  const toast = useToast();
  const segs = useAsync(() => api<{ items: Segment[] }>(`/segments/${project.key}/${envKey}`), [project.key, envKey]);
  const [editing, setEditing] = useState<Segment | null | 'new'>(null);
  const env = project.environments.find((e) => e.key === envKey);
  useEffect(() => setEditing(null), [envKey]);
  const remove = async (s: Segment) => {
    if (!confirm(`Delete segment ${s.name}?`)) return;
    try { await api(`/segments/${project.key}/${envKey}/${s.key}`, { method: 'DELETE' }); segs.reload(); toast('Segment deleted'); }
    catch (x: any) { toast(x.message, true); }
  };
  return (
    <div className="stack">
      <div className="spread">
        <div><h1>Segments</h1><div className="muted">Reusable groups of contexts in <span className="dot" style={{ background: env?.color }} /> {env?.name}. Use them in flag rules with “is in segment”.</div></div>
        {canWrite(user) && <button className="primary" onClick={() => setEditing('new')}>New segment</button>}
      </div>
      <div className="card" style={{ padding: 0 }}>
        {(segs.data?.items.length ?? 0) === 0 && !segs.loading && <div className="empty">No segments in this environment yet.</div>}
        {(segs.data?.items.length ?? 0) > 0 && <table>
          <thead><tr><th>Segment</th><th>Included</th><th>Rules</th><th>Changed</th><th /></tr></thead>
          <tbody>{segs.data!.items.map((s) => (
            <tr key={s.key} className="clickable" onClick={() => setEditing(s)}>
              <td><b>{s.name}</b><div className="mono muted">{s.key}</div></td>
              <td className="small">{s.unbounded ? <>{(s.memberCount ?? 0).toLocaleString()} keys <span className="pill">big</span></> : <>{s.included.length} keys{s.excluded.length ? `, ${s.excluded.length} excluded` : ''}</>}</td>
              <td className="small">{s.rules.length}</td>
              <td className="small muted">{ago(s.updatedAt)}</td>
              <td>{canWrite(user) && <button className="ghost" onClick={(e) => { e.stopPropagation(); remove(s); }}>Delete</button>}</td>
            </tr>
          ))}</tbody>
        </table>}
      </div>
      {editing && <SegmentEditor project={project.key} envKey={envKey} segment={editing === 'new' ? null : editing} readOnly={!canWrite(user)}
        onClose={() => setEditing(null)} onSaved={() => { setEditing(null); segs.reload(); }} />}
    </div>
  );
}
