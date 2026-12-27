import { useEffect, useRef, useState } from 'react';
import { ago, api, FlagSummary, fmtDate, fmtValue } from '../api';
import { PageProps } from '../nav';
import { useAsync, varColor } from '../ui';

type FlagStats = Record<string, { total: number; byVariation: Record<string, number>; lastEvaluated: number | null }>;

function SplitBar({ by, total }: { by: Record<string, number>; total: number }) {
  return (
    <div style={{ display: 'flex', height: 8, borderRadius: 4, overflow: 'hidden', background: 'var(--soft)', minWidth: 120 }}>
      {Object.entries(by).map(([v, n]) => <div key={v} title={`Variation ${Number(v) + 1}: ${n}`} style={{ width: `${(n / Math.max(total, 1)) * 100}%`, background: Number(v) < 0 ? 'var(--line)' : varColor(Number(v)) }} />)}
    </div>
  );
}

function Evaluations({ project, envKey }: { project: string; envKey: string }) {
  const stats = useAsync(() => api<{ items: FlagStats }>(`/insights/${project}/${envKey}/flags?days=7`), [project, envKey]);
  const flags = useAsync(() => api<{ items: FlagSummary[] }>(`/flags/${project}`), [project]);
  const items = (flags.data?.items ?? []).filter((f) => !f.archived);
  const s = stats.data?.items ?? {};
  const stale = items.filter((f) => !s[f.key]?.lastEvaluated || Date.now() - s[f.key].lastEvaluated! > 7 * 86400_000);
  return (
    <div className="stack">
      {stale.length > 0 && <p className="muted small">{stale.length} flag{stale.length === 1 ? '' : 's'} had no evaluations in this environment in the last 7 days, so they may be safe to remove from code.</p>}
      <div className="card" style={{ padding: 0 }}>
        <table>
          <thead><tr><th>Flag</th><th>Evaluations, 7 days</th><th>Split by variation</th><th>Last evaluated</th></tr></thead>
          <tbody>{items.map((f) => (
            <tr key={f.key} className="clickable" onClick={() => { location.hash = `/projects/${project}/flags/${f.key}`; }}>
              <td><b>{f.name}</b><div className="mono muted">{f.key}</div></td>
              <td>{(s[f.key]?.total ?? 0).toLocaleString()}</td>
              <td>{s[f.key] ? <SplitBar by={s[f.key].byVariation} total={s[f.key].total} /> : <span className="muted small">none</span>}</td>
              <td className="small muted">{s[f.key]?.lastEvaluated ? ago(s[f.key].lastEvaluated!) : 'never'}</td>
            </tr>
          ))}</tbody>
        </table>
      </div>
      <p className="muted small">Counts come from the summary events SDKs send, grouped by hour. A grey part of a bar means the SDK served its fallback value.</p>
    </div>
  );
}

function Contexts({ project, envKey }: { project: string; envKey: string }) {
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const list = useAsync(() => api<{ items: any[] }>(`/contexts/${project}/${envKey}?q=${encodeURIComponent(query)}`), [project, envKey, query]);
  const [open, setOpen] = useState<{ kind: string; key: string } | null>(null);
  const detail = useAsync(() => (open ? api<any>(`/contexts/${project}/${envKey}/${encodeURIComponent(open.kind)}/${encodeURIComponent(open.key)}/flags`) : Promise.resolve(null)), [open?.kind, open?.key, envKey]);
  return (
    <div className="stack">
      <form className="row" onSubmit={(e) => { e.preventDefault(); setQuery(q); }}>
        <input className="grow" placeholder="Search by key or name" value={q} onChange={(e) => setQ(e.target.value)} /><button>Search</button>
      </form>
      <div className="grid2">
        <div className="card" style={{ padding: 0 }}>
          {(list.data?.items.length ?? 0) === 0 && <div className="empty">No contexts recorded yet. Contexts are recorded when EVENTS_MODE is “full”.</div>}
          {(list.data?.items.length ?? 0) > 0 && <table><tbody>{list.data!.items.map((x) => (
            <tr key={`${x.kind}:${x.key}`} className="clickable" onClick={() => setOpen({ kind: x.kind, key: x.key })}>
              <td><b>{x.name ?? x.key}</b><div className="mono muted small">{x.kind}: {x.key}</div></td><td className="small muted">{ago(x.lastSeen)}</td>
            </tr>
          ))}</tbody></table>}
        </div>
        <div className="card">
          {!open && <p className="muted">Pick a context to see what every flag serves it right now.</p>}
          {open && detail.data && <div className="stack">
            <h3>{open.kind}: {open.key}</h3>
            <pre className="json">{JSON.stringify(detail.data.context, null, 2)}</pre>
            <table><tbody>{Object.entries<any>(detail.data.flags).map(([k, v]) => (
              <tr key={k}><td className="mono small">{k}</td><td className="mono small">{fmtValue(v.value)}</td><td className="small muted">{v.reason?.kind}</td></tr>
            ))}</tbody></table>
          </div>}
        </div>
      </div>
    </div>
  );
}

function Sdks({ project, envKey }: { project: string; envKey: string }) {
  const list = useAsync(() => api<{ items: any[] }>(`/sdks/${project}/${envKey}`), [project, envKey]);
  return (
    <div className="card" style={{ padding: 0 }}>
      {(list.data?.items.length ?? 0) === 0 && <div className="empty">No SDKs have reported in the last 30 days. SDKs report through diagnostic events.</div>}
      {(list.data?.items.length ?? 0) > 0 && <table>
        <thead><tr><th>SDK</th><th>Type</th><th>Platform</th><th>First seen</th><th>Last seen</th></tr></thead>
        <tbody>{list.data!.items.map((s) => (
          <tr key={s.id}><td><b>{s.sdk}</b> <span className="muted">{s.version}</span></td><td className="small">{s.source}</td><td className="small">{s.platform}</td>
            <td className="small muted">{fmtDate(s.firstSeen)}</td><td className="small muted">{ago(s.lastSeen)}</td></tr>
        ))}</tbody>
      </table>}
    </div>
  );
}

function Live({ project, envKey }: { project: string; envKey: string }) {
  const [events, setEvents] = useState<{ seq: number; at: number; event: any }[]>([]);
  const [mode, setMode] = useState('');
  const since = useRef(0);
  useEffect(() => {
    let live = true;
    since.current = 0;
    setEvents([]);
    const tick = async () => {
      try {
        const r = await api<any>(`/live-events/${project}/${envKey}?since=${since.current}`);
        if (!live) return;
        setMode(r.eventsMode);
        if (r.items.length) { since.current = r.seq; setEvents((e) => [...r.items.reverse(), ...e].slice(0, 300)); }
      } catch { /* keep polling */ }
    };
    tick();
    const t = setInterval(tick, 2000);
    return () => { live = false; clearInterval(t); };
  }, [project, envKey]);
  return (
    <div className="stack">
      <p className="muted small">Events arrive while this page is open. {mode && mode !== 'full' && <b>EVENTS_MODE is “{mode}”: set it to “full” to see live events.</b>}</p>
      <div className="card" style={{ padding: 0 }}>
        {events.length === 0 && <div className="empty">Waiting for events…</div>}
        {events.length > 0 && <table><tbody>{events.map((e) => (
          <tr key={e.seq}>
            <td className="small muted" style={{ width: 90 }}>{new Date(e.at).toLocaleTimeString()}</td>
            <td><span className="tag">{e.event.kind}</span>{e.event._source && <span className="tag">{e.event._source}</span>}</td>
            <td className="mono small">{e.event.key ?? (e.event.features ? Object.keys(e.event.features).join(', ') : e.event.context?.key ?? '')}</td>
          </tr>
        ))}</tbody></table>}
      </div>
    </div>
  );
}

function CustomEvents({ project, envKey }: { project: string; envKey: string }) {
  const list = useAsync(() => api<{ items: any[] }>(`/insights/${project}/${envKey}/events`), [project, envKey]);
  return (
    <div className="card" style={{ padding: 0 }}>
      {(list.data?.items.length ?? 0) === 0 && <div className="empty">No custom events in the last 7 days. Send them with the SDK's track().</div>}
      {(list.data?.items.length ?? 0) > 0 && <table>
        <thead><tr><th>Event key</th><th>Count, 7 days</th><th>Sum of values</th><th>Last seen</th></tr></thead>
        <tbody>{list.data!.items.map((x) => <tr key={x.key}><td className="mono">{x.key}</td><td>{x.count.toLocaleString()}</td><td>{x.sum}</td><td className="small muted">{ago(x.lastSeen)}</td></tr>)}</tbody>
      </table>}
    </div>
  );
}

export function InsightsPage({ project, envKey }: PageProps) {
  const [tab, setTab] = useState<'evaluations' | 'contexts' | 'sdks' | 'live' | 'events'>('evaluations');
  const env = project.environments.find((e) => e.key === envKey);
  const tabs: [typeof tab, string][] = [['evaluations', 'Evaluations'], ['contexts', 'Contexts'], ['sdks', 'Connected SDKs'], ['live', 'Live events'], ['events', 'Custom events']];
  return (
    <div>
      <h1>Insights</h1>
      <div className="muted">What SDKs report in <span className="dot" style={{ background: env?.color }} /> {env?.name}</div>
      <div className="tabs" role="tablist">{tabs.map(([k, l]) => <button key={k} role="tab" aria-selected={tab === k} className={tab === k ? 'active' : ''} onClick={() => setTab(k)}>{l}</button>)}</div>
      {tab === 'evaluations' && <Evaluations project={project.key} envKey={envKey} />}
      {tab === 'contexts' && <Contexts project={project.key} envKey={envKey} />}
      {tab === 'sdks' && <Sdks project={project.key} envKey={envKey} />}
      {tab === 'live' && <Live project={project.key} envKey={envKey} />}
      {tab === 'events' && <CustomEvents project={project.key} envKey={envKey} />}
    </div>
  );
}

/** Evaluations per variation per day for one flag, as a small stacked bar chart. */
export function FlagInsights({ project, envKey, flagKey, variations }: { project: string; envKey: string; flagKey: string; variations: { value: unknown; name?: string }[] }) {
  const series = useAsync(() => api<{ items: { time: number; variation: number; count: number }[] }>(`/insights/${project}/${envKey}/flags/${flagKey}?days=14`), [project, envKey, flagKey]);
  const days: { day: string; by: Record<number, number>; total: number }[] = [];
  for (let i = 13; i >= 0; i--) {
    const d = new Date(Date.now() - i * 86400_000);
    days.push({ day: d.toISOString().slice(0, 10), by: {}, total: 0 });
  }
  for (const x of series.data?.items ?? []) {
    const d = days.find((dd) => dd.day === new Date(x.time).toISOString().slice(0, 10));
    if (d) { d.by[x.variation] = (d.by[x.variation] ?? 0) + x.count; d.total += x.count; }
  }
  const max = Math.max(1, ...days.map((d) => d.total));
  const total = days.reduce((a, d) => a + d.total, 0);
  return (
    <div className="card stack">
      <div className="spread"><h3>Evaluations per day, last 14 days</h3><span className="muted small">{total.toLocaleString()} in total</span></div>
      <svg viewBox="0 0 700 180" role="img" aria-label={`Evaluations per day for ${flagKey}`} style={{ width: '100%', height: 180 }}>
        {days.map((d, i) => {
          let y = 160;
          return (
            <g key={d.day}>
              {Object.entries(d.by).map(([v, n]) => {
                const h = (n / max) * 140;
                y -= h;
                return <rect key={v} x={i * 50 + 8} y={y} width={34} height={h} fill={Number(v) < 0 ? 'var(--line)' : varColor(Number(v))}><title>{`${d.day} variation ${Number(v) + 1}: ${n}`}</title></rect>;
              })}
              <text x={i * 50 + 25} y={176} fontSize="10" textAnchor="middle" fill="var(--muted)">{d.day.slice(5)}</text>
            </g>
          );
        })}
      </svg>
      <div className="row wrap small">{variations.map((v, i) => <span key={i} className="row"><span className="dot" style={{ background: varColor(i) }} />{v.name ?? fmtValue(v.value)}</span>)}</div>
    </div>
  );
}
