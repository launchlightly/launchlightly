import { Fragment, useState } from 'react';
import { api, fmtDate } from '../api';
import { PageProps } from '../nav';
import { useAsync } from '../ui';

interface Entry {
  _id: number; date: number; actor: { name: string }; kind: string; key: string; action: string; comment: string;
  environment: { key: string; name: string } | null; before: unknown; after: unknown;
}

export function AuditList({ project, filter }: { project: string; filter?: { kind?: string; key?: string } }) {
  const [before, setBefore] = useState<number | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  const qs = new URLSearchParams({ project, limit: '50', ...(filter?.kind ? { kind: filter.kind } : {}), ...(filter?.key ? { key: filter.key } : {}), ...(before ? { before: String(before) } : {}) });
  const log = useAsync(() => api<{ items: Entry[] }>(`/auditlog?${qs}`), [qs.toString()]);
  const items = log.data?.items ?? [];
  return (
    <div className="card" style={{ padding: 0 }}>
      {items.length === 0 && !log.loading && <div className="empty">No changes recorded yet.</div>}
      {items.length > 0 && <table><tbody>
        {items.map((e) => (
          <Fragment key={e._id}>
            <tr className="clickable" onClick={() => setOpen(open === e._id ? null : e._id)}>
              <td className="small muted" style={{ width: 170 }}>{fmtDate(e.date)}</td>
              <td><b>{e.actor.name}</b> {e.action.replace(/-/g, ' ')} {e.kind} <span className="mono">{e.key}</span>
                {e.environment && <span className="muted"> in {e.environment.name}</span>}
                {e.comment && <div className="small muted">“{e.comment}”</div>}</td>
            </tr>
            {open === e._id && <tr><td colSpan={2}><div className="diff">
              <div><div className="small muted">Before</div><pre className="json">{JSON.stringify(e.before, null, 2) ?? '—'}</pre></div>
              <div><div className="small muted">After</div><pre className="json">{JSON.stringify(e.after, null, 2) ?? '—'}</pre></div>
            </div></td></tr>}
          </Fragment>
        ))}
      </tbody></table>}
      <div className="row" style={{ padding: 10 }}>
        {before && <button onClick={() => setBefore(null)}>Newest</button>}
        {items.length === 50 && <button onClick={() => setBefore(items[items.length - 1]._id)}>Older</button>}
      </div>
    </div>
  );
}

export function AuditPage({ project }: PageProps) {
  return (
    <div className="stack">
      <div><h1>Audit log</h1><div className="muted">Every change in {project.name}, newest first. Click an entry to see what changed.</div></div>
      <AuditList project={project.key} />
    </div>
  );
}
