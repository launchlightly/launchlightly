import { useState } from 'react';
import { api, fmtDate } from '../api';
import { useAsync, useToast } from '../ui';

export function Schedule({ project, envKey, flagKey, readOnly }: { project: string; envKey: string; flagKey: string; readOnly: boolean }) {
  const toast = useToast();
  const base = `/flags/${project}/${flagKey}/environments/${envKey}/scheduled`;
  const list = useAsync(() => api<{ items: any[] }>(base), [base]);
  const [action, setAction] = useState<'turnFlagOn' | 'turnFlagOff'>('turnFlagOn');
  const [when, setWhen] = useState('');
  const [comment, setComment] = useState('');
  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await api(base, { body: { executionDate: new Date(when).getTime(), instructions: [{ kind: action }], comment } });
      toast('Change scheduled'); setWhen(''); setComment(''); list.reload();
    } catch (x: any) { toast(x.message, true); }
  };
  const items = list.data?.items ?? [];
  return (
    <div className="card stack">
      <h3>Scheduled changes</h3>
      {!readOnly && <form className="row wrap" onSubmit={add}>
        <select value={action} onChange={(e) => setAction(e.target.value as any)} aria-label="Scheduled action">
          <option value="turnFlagOn">Turn on</option><option value="turnFlagOff">Turn off</option>
        </select>
        <input type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} required aria-label="When" />
        <input placeholder="Comment (optional)" value={comment} onChange={(e) => setComment(e.target.value)} />
        <button>Schedule</button>
      </form>}
      {items.length === 0 && <p className="muted small">Nothing scheduled.</p>}
      {items.length > 0 && <table><tbody>{items.map((s) => (
        <tr key={s._id}>
          <td className="small">{fmtDate(s.executionDate)}</td>
          <td className="small">{s.instructions.map((i: any) => i.kind === 'turnFlagOn' ? 'Turn on' : i.kind === 'turnFlagOff' ? 'Turn off' : i.kind).join(', ')}{s.comment && <span className="muted"> · {s.comment}</span>}</td>
          <td><span className={`pill ${s.status === 'done' ? 'on' : 'off'}`}>{s.status}</span>{s.result && <div className="danger-text small">{s.result}</div>}</td>
          <td>{s.status === 'pending' && !readOnly && <button className="ghost" onClick={async () => { await api(`${base}/${s._id}`, { method: 'DELETE' }); list.reload(); }}>Cancel</button>}</td>
        </tr>
      ))}</tbody></table>}
    </div>
  );
}
