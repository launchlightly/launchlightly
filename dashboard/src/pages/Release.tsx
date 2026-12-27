import { useState } from 'react';
import { ago, api, Project } from '../api';
import { PageProps } from '../nav';
import { Modal, useAsync, useToast } from '../ui';

interface Stage { allocation: number; durationMillis: number }
interface Rollout { _id: string; kind: string; status: string; variation: number; controlVariation: number; stages: Stage[]; currentStage: number | null;
  currentAllocation: number | null; stageStartedAt: number; metrics: { key: string; regressionThreshold: number }[]; result?: any; createdAt: number }
interface Pipeline { key: string; name: string; description: string; phases: { id: string; name: string; audiences: { _id: string; name: string; environment: { key: string; name: string }; configuration: any }[] }[] }
interface Release { releasePipelineKey: string; name: string; releaseVariation: number; phases: { _id: string; _name: string; status: string; _audiences: { _id: string; name: string; status: string; environment: { key: string; name: string } }[] }[] }
interface MigrationRow { stage: string; operation: string; count: number; invoked: { old: number; new: number }; errorRate: { old: number | null; new: number | null };
  latencyMs: { old: number | null; new: number | null }; consistency: { checks: number; inconsistent: number; rate: number | null } }

const pct = (n: number | null | undefined) => (n === null || n === undefined ? '–' : `${Math.round(n * 1000) / 10}%`);
const mins = (ms: number) => (ms >= 3600_000 ? `${Math.round(ms / 360_000) / 10} h` : `${Math.round(ms / 6000) / 10} min`);
const STATUS: Record<string, string> = { running: 'Rolling out', completed: 'Released', rolled_back: 'Rolled back', stopped: 'Stopped' };

/** The Release tab on a flag: rollouts in this environment, its release pipeline, and migration health for migration flags. */
export function FlagRelease({ project, flag, envKey, canEdit }: { project: Project; flag: any; envKey: string; canEdit: boolean }) {
  const toast = useToast();
  const env = project.environments.find((e) => e.key === envKey);
  const rpath = `/projects/${project.key}/flags/${flag.key}/environments/${envKey}/rollouts`;
  const rollouts = useAsync(() => api<{ items: Rollout[] }>(rpath), [rpath]);
  const release = useAsync(() => api<Release>(`/flags/${project.key}/${flag.key}/release`).catch(() => null), [project.key, flag.key]);
  const pipelines = useAsync(() => api<{ items: Pipeline[] }>(`/projects/${project.key}/release-pipelines`), [project.key]);
  const metrics = useAsync(() => api<{ items: { key: string; name: string }[] }>(`/metrics/${project.key}`).catch(() => ({ items: [] })), [project.key]);
  const migration = useAsync(() => (flag.purpose === 'migration' ? api<{ items: MigrationRow[] }>(`/projects/${project.key}/flags/${flag.key}/environments/${envKey}/migration-metrics`) : Promise.resolve(null)), [flag.key, envKey]);
  const [form, setForm] = useState<{ kind: 'progressive' | 'guarded'; variation: number; stages: string; metric: string; threshold: string } | null>(null);
  const run = async (fn: () => Promise<any>, ok: string) => { try { await fn(); toast(ok); rollouts.reload(); release.reload(); } catch (x: any) { toast(x.message, true); } };
  const running = rollouts.data?.items.find((r) => r.status === 'running');
  const vname = (i: number) => flag.variations[i]?.name ?? JSON.stringify(flag.variations[i]?.value);

  return (
    <div className="stack">
      {migration.data && <div className="card" style={{ padding: 0 }}>
        <div style={{ padding: 12 }}><h3>Migration health in {env?.name}</h3><div className="muted small">From the SDKs' migration events over the last 24 hours.</div></div>
        {migration.data.items.length === 0 ? <div className="empty">No migration operations reported yet.</div> : <table>
          <thead><tr><th>Stage</th><th>Operation</th><th>Calls</th><th>Errors (old / new)</th><th>Latency ms (old / new)</th><th>Consistent</th></tr></thead>
          <tbody>{migration.data.items.map((m) => <tr key={m.stage + m.operation}><td className="mono">{m.stage}</td><td>{m.operation}</td><td>{m.count}</td>
            <td>{pct(m.errorRate.old)} / {pct(m.errorRate.new)}</td><td>{m.latencyMs.old?.toFixed(1) ?? '–'} / {m.latencyMs.new?.toFixed(1) ?? '–'}</td>
            <td>{m.consistency.checks ? `${pct(m.consistency.rate)} of ${m.consistency.checks}` : '–'}</td></tr>)}</tbody></table>}
      </div>}

      <div className="card" style={{ padding: 0 }}>
        <div className="spread" style={{ padding: 12 }}><div><h3>Rollouts in {env?.name}</h3><div className="muted small">Release a variation to more people step by step. A guarded rollout watches metrics and rolls back by itself when one gets worse.</div></div>
          {canEdit && !running && <button className="primary" onClick={() => setForm({ kind: 'progressive', variation: 0, stages: '1, 5, 10, 25, 50', metric: '', threshold: '5' })}>Start rollout</button>}</div>
        {(rollouts.data?.items.length ?? 0) === 0 ? <div className="empty">No rollouts yet.</div> : <table>
          <thead><tr><th>Rollout</th><th>Status</th><th>Now</th><th /></tr></thead>
          <tbody>{rollouts.data!.items.map((r) => <tr key={r._id}>
            <td>{r.kind === 'guarded' ? 'Guarded' : 'Progressive'}: {vname(r.variation)} over {vname(r.controlVariation)}<div className="muted small">{r.stages.map((s) => `${s.allocation / 1000}% for ${mins(s.durationMillis)}`).join(', ')}{r.metrics.length ? `; watching ${r.metrics.map((m) => m.key).join(', ')}` : ''}</div></td>
            <td><span className={`pill ${r.status === 'completed' ? 'on' : 'off'}`}>{STATUS[r.status] ?? r.status}</span>
              {r.status === 'rolled_back' && r.result && <div className="danger-text small">{r.result.metric} got {pct(r.result.worseBy)} worse</div>}</td>
            <td className="small">{r.status === 'running' ? `${(r.currentAllocation ?? 0) / 1000}%, step ${(r.currentStage ?? 0) + 1} of ${r.stages.length} since ${ago(r.stageStartedAt)}` : ago(r.createdAt)}</td>
            <td>{canEdit && r.status === 'running' && <><button className="ghost" onClick={() => run(() => api(`${rpath}/${r._id}/stop`, { body: { serve: 'release' } }), 'Released to everyone')}>Release now</button>
              <button className="ghost" onClick={() => run(() => api(`${rpath}/${r._id}/stop`, { body: { serve: 'control' } }), 'Rolled back')}>Roll back</button></>}</td>
          </tr>)}</tbody></table>}
      </div>

      <div className="card stack">
        <h3>Release pipeline</h3>
        {release.data ? <>
          <div className="muted small">In <b>{release.data.name}</b>, releasing {vname(release.data.releaseVariation)}.</div>
          {release.data.phases.map((ph, i) => <div key={ph._id} className="spread">
            <div><b>{i + 1}. {ph._name}</b> <span className={`pill ${ph.status === 'complete' ? 'on' : 'off'}`}>{ph.status.replace('_', ' ')}</span>
              <div className="muted small">{ph._audiences.map((a) => `${a.environment.name}: ${a.status.replace('_', ' ')}`).join(', ')}</div></div>
            {canEdit && <div className="row">
              {ph.status === 'not_started' && (i === 0 || release.data!.phases[i - 1].status === 'complete') && <button onClick={() => run(() => api(`/projects/${project.key}/flags/${flag.key}/release/phases/${ph._id}`, { method: 'PUT', body: { status: 'active' } }), `Started ${ph._name}`)}>Start phase</button>}
              {ph.status === 'active' && <button onClick={() => run(() => api(`/projects/${project.key}/flags/${flag.key}/release/phases/${ph._id}`, { method: 'PUT', body: { status: 'complete' } }), `Completed ${ph._name}`)}>Complete phase</button>}
            </div>}
          </div>)}
          {canEdit && <div><button className="ghost" onClick={() => run(() => api(`/flags/${project.key}/${flag.key}/release`, { method: 'DELETE' }), 'Removed from the pipeline')}>Remove from pipeline</button></div>}
        </> : (pipelines.data?.items.length ?? 0) === 0 ? <div className="muted small">No release pipelines in this project. Create one on the Releases page.</div>
          : canEdit && <div className="row">{pipelines.data!.items.map((p) => <button key={p.key} onClick={() => run(() => api(`/projects/${project.key}/flags/${flag.key}/release`, { method: 'PUT', body: { releasePipelineKey: p.key } }), `Added to ${p.name}`)}>Add to {p.name}</button>)}</div>}
      </div>

      {form && <Modal title={`Start a rollout in ${env?.name}`} onClose={() => setForm(null)}>
        <div className="stack">
          <div className="grid2">
            <label className="field"><span>Kind</span><select value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value as any })}>
              <option value="progressive">Progressive</option><option value="guarded">Guarded (watches a metric)</option></select></label>
            <label className="field"><span>Release</span><select value={form.variation} onChange={(e) => setForm({ ...form, variation: Number(e.target.value) })}>
              {flag.variations.map((_: any, i: number) => <option key={i} value={i}>{vname(i)}</option>)}</select></label>
          </div>
          <label className="field"><span>Steps (percent, each held for an hour)</span><input value={form.stages} onChange={(e) => setForm({ ...form, stages: e.target.value })} /></label>
          {form.kind === 'guarded' && <div className="grid2">
            <label className="field"><span>Metric</span><select value={form.metric} onChange={(e) => setForm({ ...form, metric: e.target.value })}>
              <option value="">Choose a metric</option>{metrics.data?.items.map((m) => <option key={m.key} value={m.key}>{m.name}</option>)}</select></label>
            <label className="field"><span>Roll back if worse by (%)</span><input value={form.threshold} onChange={(e) => setForm({ ...form, threshold: e.target.value })} /></label>
          </div>}
        </div>
        <div className="modal-actions"><button onClick={() => setForm(null)}>Cancel</button><button className="primary" disabled={form.kind === 'guarded' && !form.metric} onClick={() => {
          const stages = form.stages.split(',').map((x) => Number(x.trim())).filter((x) => x > 0 && x <= 100).map((x) => ({ allocation: Math.round(x * 1000), durationMillis: 3600_000 }));
          run(() => api(rpath, { body: { kind: form.kind, variation: form.variation, stages, metrics: form.kind === 'guarded' ? [{ key: form.metric, regressionThreshold: Number(form.threshold) / 100 }] : [] } }), 'Rollout started')
            .then(() => setForm(null));
        }}>Start</button></div>
      </Modal>}
    </div>
  );
}

/** Releases page: release pipelines, holdouts and flags that are ready to clean up. */
export function ReleasesPage({ project, envKey, user }: PageProps) {
  const toast = useToast();
  const pipelines = useAsync(() => api<{ items: Pipeline[] }>(`/projects/${project.key}/release-pipelines`), [project.key]);
  const holdouts = useAsync(() => api<{ items: any[] }>(`/projects/${project.key}/environments/${envKey}/holdouts`), [project.key, envKey]);
  const statuses = useAsync(() => api<{ items: { key: string; name: string; lastRequested?: string }[] }>(`/flag-statuses/${project.key}/${envKey}`), [project.key, envKey]);
  const [pform, setPform] = useState<{ name: string; phases: { name: string; envs: string[]; strategy: string }[] } | null>(null);
  const [hform, setHform] = useState<{ name: string; amount: string } | null>(null);
  const admin = user.role === 'admin';
  const env = project.environments.find((e) => e.key === envKey);
  const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  const run = async (fn: () => Promise<any>, ok: string, after: () => void) => { try { await fn(); toast(ok); after(); } catch (x: any) { toast(x.message, true); } };
  const counts = (statuses.data?.items ?? []).reduce((m, s) => ({ ...m, [s.name]: (m[s.name] ?? 0) + 1 }), {} as Record<string, number>);
  return (
    <div className="stack">
      <div><h1>Releases</h1><div className="muted">Release pipelines move a flag through your environments in order. Holdouts keep a group out of experiments.</div></div>
      <div className="card" style={{ padding: 0 }}>
        <div className="spread" style={{ padding: 12 }}><h3>Release pipelines</h3>{admin && <button className="primary" onClick={() => setPform({ name: '', phases: [{ name: 'Testing', envs: [project.environments.find((e) => e.key !== 'production')?.key ?? project.environments[0].key], strategy: 'immediate-rollout' }, { name: 'Production', envs: ['production'], strategy: 'progressive-rollout' }] })}>New pipeline</button>}</div>
        {(pipelines.data?.items.length ?? 0) === 0 ? <div className="empty">No release pipelines yet.</div> : <table>
          <thead><tr><th>Pipeline</th><th>Phases</th><th /></tr></thead>
          <tbody>{pipelines.data!.items.map((p) => <tr key={p.key}><td><b>{p.name}</b><div className="mono muted small">{p.key}</div></td>
            <td className="small">{p.phases.map((ph) => `${ph.name} (${ph.audiences.map((a) => a.environment.name).join(', ')})`).join(' → ')}</td>
            <td>{admin && <button className="ghost" onClick={() => run(() => api(`/projects/${project.key}/release-pipelines/${p.key}`, { method: 'DELETE' }), 'Pipeline deleted', pipelines.reload)}>Delete</button>}</td></tr>)}</tbody></table>}
      </div>
      <div className="card" style={{ padding: 0 }}>
        <div className="spread" style={{ padding: 12 }}><h3>Holdouts in {env?.name}</h3><button onClick={() => setHform({ name: '', amount: '5' })}>New holdout</button></div>
        {(holdouts.data?.items.length ?? 0) === 0 ? <div className="empty">No holdouts. Add one, then pick it when you create an experiment.</div> : <table>
          <thead><tr><th>Holdout</th><th>Held out</th><th>Experiments</th><th /></tr></thead>
          <tbody>{holdouts.data!.items.map((h) => <tr key={h.key}><td><b>{h.name}</b><div className="mono muted small">{h.key}</div></td><td>{h.holdoutAmount}%</td>
            <td className="small">{h.experiments.map((x: any) => `${x.name} (${x.status.replace('_', ' ')})`).join(', ') || 'None'}</td>
            <td>{h.status === 'enabled' ? <button className="ghost" onClick={() => run(() => api(`/projects/${project.key}/environments/${envKey}/holdouts/${h.key}`, { method: 'PATCH', body: { instructions: [{ kind: 'endHoldout' }] } }), 'Holdout ended', holdouts.reload)}>End</button> : <span className="muted small">Ended</span>}</td></tr>)}</tbody></table>}
      </div>
      <div className="card" style={{ padding: 0 }}>
        <div style={{ padding: 12 }}><h3>Flag health in {env?.name}</h3><div className="muted small">{['new', 'active', 'launched', 'inactive'].map((n) => `${counts[n] ?? 0} ${n}`).join(', ')}. Launched and inactive flags are candidates to remove from code.</div></div>
        <table><thead><tr><th>Flag</th><th>Status</th><th>Last evaluated</th></tr></thead>
          <tbody>{(statuses.data?.items ?? []).filter((s) => s.name === 'launched' || s.name === 'inactive').map((s) => <tr key={s.key} className="clickable" onClick={() => { location.hash = `#/projects/${project.key}/flags/${s.key}`; }}>
            <td className="mono">{s.key}</td><td><span className="pill off">{s.name}</span></td><td className="small">{s.lastRequested ? ago(Date.parse(s.lastRequested)) : 'Never'}</td></tr>)}</tbody></table>
      </div>

      {pform && <Modal title="New release pipeline" onClose={() => setPform(null)} wide>
        <div className="stack">
          <label className="field"><span>Name</span><input autoFocus value={pform.name} onChange={(e) => setPform({ ...pform, name: e.target.value })} /></label>
          {pform.phases.map((ph, i) => <div key={i} className="grid2">
            <label className="field"><span>Phase {i + 1}</span><input value={ph.name} onChange={(e) => setPform({ ...pform, phases: pform.phases.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)) })} /></label>
            <div className="row">
              <select multiple value={ph.envs} onChange={(e) => setPform({ ...pform, phases: pform.phases.map((x, j) => (j === i ? { ...x, envs: [...e.target.selectedOptions].map((o) => o.value) } : x)) })}>
                {project.environments.map((e) => <option key={e.key} value={e.key}>{e.name}</option>)}</select>
              <select value={ph.strategy} onChange={(e) => setPform({ ...pform, phases: pform.phases.map((x, j) => (j === i ? { ...x, strategy: e.target.value } : x)) })}>
                <option value="immediate-rollout">All at once</option><option value="progressive-rollout">Progressive</option></select>
              <button className="ghost" onClick={() => setPform({ ...pform, phases: pform.phases.filter((_, j) => j !== i) })}>Remove</button>
            </div>
          </div>)}
          <div><button onClick={() => setPform({ ...pform, phases: [...pform.phases, { name: `Phase ${pform.phases.length + 1}`, envs: [], strategy: 'immediate-rollout' }] })}>Add phase</button></div>
        </div>
        <div className="modal-actions"><button onClick={() => setPform(null)}>Cancel</button><button className="primary" disabled={!pform.name} onClick={() =>
          run(() => api(`/projects/${project.key}/release-pipelines`, { body: { key: slug(pform.name), name: pform.name, phases: pform.phases.map((ph) => ({ name: ph.name,
            audiences: ph.envs.map((k) => ({ environmentKey: k, name: project.environments.find((e) => e.key === k)?.name ?? k, configuration: { releaseStrategy: ph.strategy } })) })) } }),
          'Pipeline created', () => { setPform(null); pipelines.reload(); })}>Create pipeline</button></div>
      </Modal>}
      {hform && <Modal title={`New holdout in ${env?.name}`} onClose={() => setHform(null)}>
        <div className="grid2">
          <label className="field"><span>Name</span><input autoFocus value={hform.name} onChange={(e) => setHform({ ...hform, name: e.target.value })} /></label>
          <label className="field"><span>Percent held out</span><input value={hform.amount} onChange={(e) => setHform({ ...hform, amount: e.target.value })} /></label>
        </div>
        <div className="modal-actions"><button onClick={() => setHform(null)}>Cancel</button><button className="primary" disabled={!hform.name} onClick={() =>
          run(() => api(`/projects/${project.key}/environments/${envKey}/holdouts`, { body: { key: slug(hform.name), name: hform.name, holdoutamount: hform.amount } }), 'Holdout created', () => { setHform(null); holdouts.reload(); })}>Create holdout</button></div>
      </Modal>}
    </div>
  );
}
