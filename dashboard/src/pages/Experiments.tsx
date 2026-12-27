import { useState } from 'react';
import { ago, api, FlagSummary, fmtValue } from '../api';
import { canWrite, PageProps } from '../nav';
import { Modal, useAsync, useToast, varColor } from '../ui';

interface Metric { key: string; name: string; description: string; kind: 'custom' | 'pageview' | 'click'; eventKey?: string; isNumeric: boolean; unit: string; successCriteria: string; urls: any[]; selector?: string }
interface Treatment { name: string; variation: number; allocation: number; baseline: boolean }
interface Experiment {
  key: string; name: string; description: string; hypothesis: string; flagKey: string; ruleId: string; randomizationUnit: string;
  treatments: Treatment[]; metrics: string[]; primaryMetric: string; status: 'not_started' | 'running' | 'stopped'; iteration: number;
  startedAt?: number; stoppedAt?: number; winnerVariation?: number;
}
interface Arm { variation: number; name: string; baseline: boolean; exposures: number; conversions: number; n: number; conversionRate: number | null; mean: number | null;
  probabilityToBeBest: number; probabilityToBeatBaseline: number | null; relativeDifference: { median: number; lower: number; upper: number } | null }

const pct = (x: number | null | undefined, d = 1) => (x === null || x === undefined ? '–' : `${(x * 100).toFixed(d)}%`);

function MetricForm({ project, onClose, onSaved }: { project: string; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const [m, setM] = useState<any>({ key: '', name: '', kind: 'custom', eventKey: '', isNumeric: false, unit: '', successCriteria: 'HigherThanBaseline', urlKind: 'substring', url: '', selector: '' });
  const save = async () => {
    const urls = m.kind === 'custom' ? [] : [m.urlKind === 'exact' || m.urlKind === 'canonical' ? { kind: m.urlKind, url: m.url } : m.urlKind === 'regex' ? { kind: 'regex', pattern: m.url } : { kind: 'substring', substring: m.url }];
    try {
      await api(`/metrics/${project}`, { body: { key: m.key || m.name.toLowerCase().replace(/[^a-z0-9]+/g, '-'), name: m.name, kind: m.kind, eventKey: m.eventKey,
        isNumeric: m.isNumeric, unit: m.unit, successCriteria: m.successCriteria, urls, selector: m.selector } });
      toast('Metric created'); onSaved();
    } catch (x: any) { toast(x.message, true); }
  };
  return (
    <Modal title="New metric" onClose={onClose}>
      <div className="stack">
        <div className="grid2">
          <label className="field"><span>Name</span><input autoFocus value={m.name} onChange={(e) => setM({ ...m, name: e.target.value })} /></label>
          <label className="field"><span>Kind</span><select value={m.kind} onChange={(e) => setM({ ...m, kind: e.target.value })}>
            <option value="custom">Custom event (track() in code)</option><option value="pageview">Page view (browser)</option><option value="click">Click (browser)</option></select></label>
        </div>
        {m.kind === 'custom' && <div className="grid2">
          <label className="field"><span>Event key</span><input className="mono" value={m.eventKey} onChange={(e) => setM({ ...m, eventKey: e.target.value })} /></label>
          <label className="field"><span>Measures</span><select value={m.isNumeric ? 'n' : 'c'} onChange={(e) => setM({ ...m, isNumeric: e.target.value === 'n' })}>
            <option value="c">Conversion (did it happen)</option><option value="n">Numeric value (average of metric values)</option></select></label>
        </div>}
        {m.kind !== 'custom' && <div className="grid2">
          <label className="field"><span>URL match</span><select value={m.urlKind} onChange={(e) => setM({ ...m, urlKind: e.target.value })}>
            <option value="substring">contains</option><option value="exact">is exactly</option><option value="canonical">is (ignoring query)</option><option value="regex">matches regex</option></select></label>
          <label className="field"><span>URL</span><input value={m.url} onChange={(e) => setM({ ...m, url: e.target.value })} /></label>
        </div>}
        {m.kind === 'click' && <label className="field"><span>CSS selector</span><input className="mono" value={m.selector} onChange={(e) => setM({ ...m, selector: e.target.value })} placeholder=".buy-button" /></label>}
        <label className="field"><span>Better when</span><select value={m.successCriteria} onChange={(e) => setM({ ...m, successCriteria: e.target.value })}>
          <option value="HigherThanBaseline">higher</option><option value="LowerThanBaseline">lower</option></select></label>
      </div>
      <div className="modal-actions"><button onClick={onClose}>Cancel</button><button className="primary" disabled={!m.name} onClick={save}>Create metric</button></div>
    </Modal>
  );
}

function ExperimentForm({ project, envKey, metrics, onClose, onSaved }: { project: string; envKey: string; metrics: Metric[]; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const flags = useAsync(() => api<{ items: FlagSummary[] }>(`/flags/${project}`), [project]);
  const [x, setX] = useState<any>({ name: '', hypothesis: '', flagKey: '', ruleId: 'fallthrough', randomizationUnit: 'user', metrics: [] as string[] });
  const [alloc, setAlloc] = useState<Record<number, number>>({});
  const [baseline, setBaseline] = useState(0);
  const flag = flags.data?.items.find((f) => f.key === x.flagKey);
  const detail = useAsync(() => (x.flagKey ? api<any>(`/flags/${project}/${x.flagKey}`) : Promise.resolve(null)), [x.flagKey]);
  const rules: { id: string; description?: string }[] = detail.data?.environments?.[envKey]?.rules ?? [];
  const save = async () => {
    const treatments = (flag?.variations ?? []).map((v, i) => ({ name: v.name || fmtValue(v.value), variation: i, allocationPercent: alloc[i] ?? 0, baseline: i === baseline }))
      .filter((t) => t.allocationPercent > 0);
    try {
      await api(`/projects/${project}/environments/${envKey}/experiments`, { body: { ...x, key: x.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''),
        treatments, primaryMetric: x.metrics[0] } });
      toast('Experiment created. Start it when you are ready.'); onSaved();
    } catch (e: any) { toast(e.message, true); }
  };
  return (
    <Modal title="New experiment" onClose={onClose} wide>
      <div className="stack">
        <div className="grid2">
          <label className="field"><span>Name</span><input autoFocus value={x.name} onChange={(e) => setX({ ...x, name: e.target.value })} /></label>
          <label className="field"><span>Hypothesis</span><input value={x.hypothesis} onChange={(e) => setX({ ...x, hypothesis: e.target.value })} /></label>
        </div>
        <div className="grid2">
          <label className="field"><span>Flag</span><select value={x.flagKey} onChange={(e) => { setX({ ...x, flagKey: e.target.value, ruleId: 'fallthrough' }); setAlloc({}); }}>
            <option value="">Choose a flag…</option>{flags.data?.items.filter((f) => !f.archived).map((f) => <option key={f.key} value={f.key}>{f.name}</option>)}</select></label>
          <label className="field"><span>Runs on</span><select value={x.ruleId} onChange={(e) => setX({ ...x, ruleId: e.target.value })}>
            <option value="fallthrough">Default rule</option>{rules.map((r, i) => <option key={r.id} value={r.id}>Rule {i + 1}{r.description ? `: ${r.description}` : ''}</option>)}</select></label>
        </div>
        {flag && <div className="card stack"><b>Treatments</b>
          {flag.variations.map((v, i) => (
            <div className="row" key={i}>
              <span className="dot" style={{ background: varColor(i) }} /><span className="grow">{v.name || fmtValue(v.value)}</span>
              <input type="number" min={0} max={100} style={{ width: 80 }} aria-label={`Allocation for ${fmtValue(v.value)}`} value={alloc[i] ?? 0} onChange={(e) => setAlloc({ ...alloc, [i]: Number(e.target.value) })} />%
              <label className="row small"><input type="radio" name="baseline" checked={baseline === i} onChange={() => setBaseline(i)} /> baseline</label>
            </div>))}
          <p className="muted small">Traffic left over gets the baseline and is not counted.</p>
        </div>}
        <label className="field"><span>Metrics (the first one you tick is the primary metric)</span>
          <div className="row wrap">{metrics.map((m) => <label key={m.key} className="row small"><input type="checkbox" checked={x.metrics.includes(m.key)}
            onChange={(e) => setX({ ...x, metrics: e.target.checked ? [...x.metrics, m.key] : x.metrics.filter((k: string) => k !== m.key) })} />{m.name}</label>)}</div></label>
        {metrics.length === 0 && <p className="muted small">Create a metric first.</p>}
      </div>
      <div className="modal-actions"><button onClick={onClose}>Cancel</button><button className="primary" disabled={!x.name || !flag || !x.metrics.length} onClick={save}>Create experiment</button></div>
    </Modal>
  );
}

function Results({ project, envKey, x, metrics }: { project: string; envKey: string; x: Experiment; metrics: Metric[] }) {
  const [metric, setMetric] = useState(x.primaryMetric);
  const res = useAsync(() => api<{ treatments: Arm[]; metric: Metric }>(`/projects/${project}/environments/${envKey}/experiments/${x.key}/results?metric=${metric}`), [x.key, metric, x.iteration, x.status]);
  const m = res.data?.metric;
  return (
    <div className="stack">
      <div className="row"><span className="small muted">Metric</span>
        <select value={metric} onChange={(e) => setMetric(e.target.value)}>{x.metrics.map((k) => <option key={k} value={k}>{metrics.find((mm) => mm.key === k)?.name ?? k}{k === x.primaryMetric ? ' (primary)' : ''}</option>)}</select>
        <button className="ghost" onClick={res.reload}>Refresh</button></div>
      <table>
        <thead><tr><th>Treatment</th><th>Exposed</th><th>{m?.isNumeric ? 'Mean' : 'Conversion rate'}</th><th>Change vs baseline (90% interval)</th><th>Chance to beat baseline</th><th>Chance to be best</th></tr></thead>
        <tbody>{(res.data?.treatments ?? []).map((t) => (
          <tr key={t.variation}>
            <td><span className="dot" style={{ background: varColor(t.variation) }} /> <b>{t.name}</b>{t.baseline && <span className="muted small"> baseline</span>}</td>
            <td>{t.exposures.toLocaleString()}</td>
            <td>{m?.isNumeric ? (t.mean === null ? '–' : `${t.mean.toFixed(2)} ${m.unit}`) : `${pct(t.conversionRate)} (${t.conversions})`}</td>
            <td>{t.relativeDifference ? `${pct(t.relativeDifference.median)} (${pct(t.relativeDifference.lower)} to ${pct(t.relativeDifference.upper)})` : '–'}</td>
            <td>{pct(t.probabilityToBeatBaseline, 0)}</td>
            <td><b>{pct(t.probabilityToBeBest, 0)}</b></td>
          </tr>))}</tbody>
      </table>
      <p className="muted small">Bayesian results. Conversion metrics count contexts that converted after being exposed; numeric metrics average the values of contexts that sent the event.</p>
    </div>
  );
}

export function ExperimentsPage({ project, envKey, user }: PageProps) {
  const toast = useToast();
  const [tab, setTab] = useState<'experiments' | 'metrics'>('experiments');
  const [creating, setCreating] = useState<'' | 'metric' | 'experiment'>('');
  const [open, setOpen] = useState<string>('');
  const metrics = useAsync(() => api<{ items: Metric[] }>(`/metrics/${project.key}`), [project.key]);
  const xs = useAsync(() => api<{ items: Experiment[] }>(`/projects/${project.key}/environments/${envKey}/experiments`), [project.key, envKey]);
  const env = project.environments.find((e) => e.key === envKey);
  const act = async (x: Experiment, what: 'start' | 'stop', winner?: number) => {
    try {
      await api(`/projects/${project.key}/environments/${envKey}/experiments/${x.key}/${what}`, { body: winner === undefined ? {} : { winnerVariation: winner } });
      toast(what === 'start' ? 'Experiment running. SDKs now split traffic between the treatments.' : 'Experiment stopped');
      xs.reload();
    } catch (e: any) { toast(e.message, true); }
  };
  const current = xs.data?.items.find((x) => x.key === open);
  return (
    <div className="stack">
      <div className="spread">
        <div><h1>Experiments</h1><div className="muted">Measure what a flag change does in <span className="dot" style={{ background: env?.color }} /> {env?.name}.</div></div>
        {canWrite(user) && <button className="primary" onClick={() => setCreating(tab === 'metrics' ? 'metric' : 'experiment')}>{tab === 'metrics' ? 'New metric' : 'New experiment'}</button>}
      </div>
      <div className="tabs" role="tablist">{(['experiments', 'metrics'] as const).map((t) => <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? 'active' : ''} onClick={() => setTab(t)}>{t === 'metrics' ? 'Metrics' : 'Experiments'}</button>)}</div>
      {tab === 'metrics' && <div className="card" style={{ padding: 0 }}>
        {(metrics.data?.items.length ?? 0) === 0 ? <div className="empty">No metrics yet.</div> : <table>
          <thead><tr><th>Metric</th><th>Kind</th><th>Measures</th><th>Better when</th></tr></thead>
          <tbody>{metrics.data!.items.map((m) => <tr key={m.key}><td><b>{m.name}</b><div className="mono muted">{m.key}</div></td>
            <td className="small">{m.kind === 'custom' ? <>track(<span className="mono">{m.eventKey}</span>)</> : m.kind === 'pageview' ? 'Page view' : <>Click on <span className="mono">{m.selector}</span></>}</td>
            <td className="small">{m.isNumeric ? `Average value${m.unit ? ` (${m.unit})` : ''}` : 'Conversion'}</td>
            <td className="small">{m.successCriteria === 'LowerThanBaseline' ? 'lower' : 'higher'}</td></tr>)}</tbody>
        </table>}
      </div>}
      {tab === 'experiments' && <div className="card" style={{ padding: 0 }}>
        {(xs.data?.items.length ?? 0) === 0 ? <div className="empty">No experiments in this environment yet.</div> : <table>
          <thead><tr><th>Experiment</th><th>Flag</th><th>Status</th><th /></tr></thead>
          <tbody>{xs.data!.items.map((x) => <tr key={x.key} className="clickable" onClick={() => setOpen(x.key)}>
            <td><b>{x.name}</b><div className="muted small">{x.hypothesis}</div></td>
            <td className="mono small">{x.flagKey}</td>
            <td><span className={`pill ${x.status === 'running' ? 'on' : 'off'}`}>{x.status === 'running' ? `Running, iteration ${x.iteration}` : x.status === 'stopped' ? 'Stopped' : 'Not started'}</span>
              {x.startedAt && <div className="muted small">started {ago(x.startedAt)}</div>}</td>
            <td>{canWrite(user) && x.status !== 'running' && <button onClick={(e) => { e.stopPropagation(); act(x, 'start'); }}>Start</button>}
              {canWrite(user) && x.status === 'running' && <button onClick={(e) => { e.stopPropagation(); act(x, 'stop'); }}>Stop</button>}</td>
          </tr>)}</tbody>
        </table>}
      </div>}
      {current && <Modal title={current.name} onClose={() => setOpen('')} wide>
        <p className="muted">{current.hypothesis}</p>
        {current.iteration > 0 ? <Results project={project.key} envKey={envKey} x={current} metrics={metrics.data?.items ?? []} /> : <p>Start the experiment to see results.</p>}
        <div className="modal-actions">
          {canWrite(user) && current.status === 'running' && current.treatments.map((t) => <button key={t.variation} onClick={() => act(current, 'stop', t.variation)}>Ship {t.name}</button>)}
          <button onClick={() => setOpen('')}>Close</button>
        </div>
      </Modal>}
      {creating === 'metric' && <MetricForm project={project.key} onClose={() => setCreating('')} onSaved={() => { setCreating(''); metrics.reload(); }} />}
      {creating === 'experiment' && <ExperimentForm project={project.key} envKey={envKey} metrics={metrics.data?.items ?? []} onClose={() => setCreating('')} onSaved={() => { setCreating(''); xs.reload(); }} />}
    </div>
  );
}
