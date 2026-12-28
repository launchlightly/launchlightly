import { Button, Group, MultiSelect, Progress, SimpleGrid, Stack, Table, Text, TextInput, Timeline } from '@mantine/core';
import { Actions, DataTable, Empty, Modal, PageHeader, Panel, Pick, Pill, useAsync, useToast } from '../ui';
import { useState } from 'react';
import { ago, api, Project } from '../api';
import { PageProps } from '../nav';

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
    <Stack className="rise">
      {migration.data && <Panel flush title={`Migration health in ${env?.name}`} sub="From the SDKs' migration events over the last 24 hours.">
        {migration.data.items.length === 0 ? <Empty>No migration operations reported yet.</Empty> : <DataTable head={['Stage', 'Operation', 'Calls', 'Errors (old / new)', 'Latency ms (old / new)', 'Consistent']}>
          {migration.data.items.map((m) => <Table.Tr key={m.stage + m.operation}><Table.Td className="mono">{m.stage}</Table.Td><Table.Td>{m.operation}</Table.Td><Table.Td>{m.count}</Table.Td>
            <Table.Td>{pct(m.errorRate.old)} / {pct(m.errorRate.new)}</Table.Td><Table.Td>{m.latencyMs.old?.toFixed(1) ?? '–'} / {m.latencyMs.new?.toFixed(1) ?? '–'}</Table.Td>
            <Table.Td>{m.consistency.checks ? `${pct(m.consistency.rate)} of ${m.consistency.checks}` : '–'}</Table.Td></Table.Tr>)}</DataTable>}
      </Panel>}

      <Panel flush title={`Rollouts in ${env?.name}`} sub="Release a variation to more people step by step. A guarded rollout watches metrics and rolls back by itself when one gets worse."
        action={canEdit && !running && <Button onClick={() => setForm({ kind: 'progressive', variation: 0, stages: '1, 5, 10, 25, 50', metric: '', threshold: '5' })}>Start rollout</Button>}>
        {(rollouts.data?.items.length ?? 0) === 0 ? <Empty loading={rollouts.loading}>No rollouts yet.</Empty> : <DataTable head={['Rollout', 'Status', 'Now', '']}>
          {rollouts.data!.items.map((r) => <Table.Tr key={r._id}>
            <Table.Td>{r.kind === 'guarded' ? 'Guarded' : 'Progressive'}: {vname(r.variation)} over {vname(r.controlVariation)}<Text size="xs" c="dimmed">{r.stages.map((s) => `${s.allocation / 1000}% for ${mins(s.durationMillis)}`).join(', ')}{r.metrics.length ? `; watching ${r.metrics.map((m) => m.key).join(', ')}` : ''}</Text></Table.Td>
            <Table.Td><Pill on={r.status === 'completed' || r.status === 'running'}>{STATUS[r.status] ?? r.status}</Pill>
              {r.status === 'rolled_back' && r.result && <Text size="sm" c="red">{r.result.metric} got {pct(r.result.worseBy)} worse</Text>}</Table.Td>
            <Table.Td>{r.status === 'running' ? <>{`${(r.currentAllocation ?? 0) / 1000}%, step ${(r.currentStage ?? 0) + 1} of ${r.stages.length} since ${ago(r.stageStartedAt)}`}<Progress mt={4} animated value={(r.currentAllocation ?? 0) / 1000} /></> : ago(r.createdAt)}</Table.Td>
            <Table.Td>{canEdit && r.status === 'running' && <Group gap={4} wrap="nowrap"><Button variant="subtle" size="compact-sm" onClick={() => run(() => api(`${rpath}/${r._id}/stop`, { body: { serve: 'release' } }), 'Released to everyone')}>Release now</Button>
              <Button variant="subtle" color="red" size="compact-sm" onClick={() => run(() => api(`${rpath}/${r._id}/stop`, { body: { serve: 'control' } }), 'Rolled back')}>Roll back</Button></Group>}</Table.Td>
          </Table.Tr>)}</DataTable>}
      </Panel>

      <Panel title="Release pipeline">
        {release.data ? <>
          <Text size="sm" c="dimmed">In <b>{release.data.name}</b>, releasing {vname(release.data.releaseVariation)}.</Text>
          <Timeline bulletSize={22} lineWidth={2} active={release.data.phases.filter((p) => p.status === 'complete').length - 1}>
            {release.data.phases.map((ph, i) => <Timeline.Item key={ph._id} bullet={i + 1} title={<Group gap="xs">{ph._name}<Pill on={ph.status === 'complete'}>{ph.status.replace('_', ' ')}</Pill></Group>}>
              <Group justify="space-between"><Text size="sm" c="dimmed">{ph._audiences.map((a) => `${a.environment.name}: ${a.status.replace('_', ' ')}`).join(', ')}</Text>
                {canEdit && ph.status === 'not_started' && (i === 0 || release.data!.phases[i - 1].status === 'complete') && <Button size="xs" variant="light" onClick={() => run(() => api(`/projects/${project.key}/flags/${flag.key}/release/phases/${ph._id}`, { method: 'PUT', body: { status: 'active' } }), `Started ${ph._name}`)}>Start phase</Button>}
                {canEdit && ph.status === 'active' && <Button size="xs" variant="light" onClick={() => run(() => api(`/projects/${project.key}/flags/${flag.key}/release/phases/${ph._id}`, { method: 'PUT', body: { status: 'complete' } }), `Completed ${ph._name}`)}>Complete phase</Button>}
              </Group>
            </Timeline.Item>)}
          </Timeline>
          {canEdit && <div><Button variant="subtle" color="red" size="compact-sm" onClick={() => run(() => api(`/flags/${project.key}/${flag.key}/release`, { method: 'DELETE' }), 'Removed from the pipeline')}>Remove from pipeline</Button></div>}
        </> : (pipelines.data?.items.length ?? 0) === 0 ? <Text size="sm" c="dimmed">No release pipelines in this project. Create one on the Releases page.</Text>
          : canEdit && <Group>{pipelines.data!.items.map((p) => <Button variant="default" key={p.key} onClick={() => run(() => api(`/projects/${project.key}/flags/${flag.key}/release`, { method: 'PUT', body: { releasePipelineKey: p.key } }), `Added to ${p.name}`)}>Add to {p.name}</Button>)}</Group>}
      </Panel>

      {form && <Modal title={`Start a rollout in ${env?.name}`} onClose={() => setForm(null)}>
        <Stack>
          <SimpleGrid cols={2}>
            <Pick label="Kind" value={form.kind} onChange={(v) => setForm({ ...form, kind: v as any })} data={[{ value: 'progressive', label: 'Progressive' }, { value: 'guarded', label: 'Guarded (watches a metric)' }]} />
            <Pick label="Release" value={String(form.variation)} onChange={(v) => setForm({ ...form, variation: Number(v) })} data={flag.variations.map((_: any, i: number) => ({ value: String(i), label: String(vname(i)) }))} />
          </SimpleGrid>
          <TextInput label="Steps (percent, each held for an hour)" value={form.stages} onChange={(e) => setForm({ ...form, stages: e.target.value })} />
          {form.kind === 'guarded' && <SimpleGrid cols={2}>
            <Pick label="Metric" placeholder="Choose a metric" value={form.metric || null} onChange={(metric) => setForm({ ...form, metric })} data={(metrics.data?.items ?? []).map((m) => ({ value: m.key, label: m.name }))} />
            <TextInput label="Roll back if worse by (%)" value={form.threshold} onChange={(e) => setForm({ ...form, threshold: e.target.value })} />
          </SimpleGrid>}
        </Stack>
        <Actions><Button variant="default" onClick={() => setForm(null)}>Cancel</Button><Button disabled={form.kind === 'guarded' && !form.metric} onClick={() => {
          const stages = form.stages.split(',').map((x) => Number(x.trim())).filter((x) => x > 0 && x <= 100).map((x) => ({ allocation: Math.round(x * 1000), durationMillis: 3600_000 }));
          run(() => api(rpath, { body: { kind: form.kind, variation: form.variation, stages, metrics: form.kind === 'guarded' ? [{ key: form.metric, regressionThreshold: Number(form.threshold) / 100 }] : [] } }), 'Rollout started')
            .then(() => setForm(null));
        }}>Start</Button></Actions>
      </Modal>}
    </Stack>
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
  const setPhase = (i: number, patch: object) => setPform({ ...pform!, phases: pform!.phases.map((x, j) => (j === i ? { ...x, ...patch } : x)) });
  return (
    <Stack gap="lg">
      <PageHeader title="Releases" sub="Release pipelines move a flag through your environments in order. Holdouts keep a group out of experiments." />
      <Panel flush title="Release pipelines" action={admin && <Button onClick={() => setPform({ name: '', phases: [{ name: 'Testing', envs: [project.environments.find((e) => e.key !== 'production')?.key ?? project.environments[0].key], strategy: 'immediate-rollout' }, { name: 'Production', envs: ['production'], strategy: 'progressive-rollout' }] })}>New pipeline</Button>}>
        {(pipelines.data?.items.length ?? 0) === 0 ? <Empty loading={pipelines.loading}>No release pipelines yet.</Empty> : <DataTable head={['Pipeline', 'Phases', '']}>
          {pipelines.data!.items.map((p) => <Table.Tr key={p.key}><Table.Td><b>{p.name}</b><Text size="xs" c="dimmed" className="mono">{p.key}</Text></Table.Td>
            <Table.Td>{p.phases.map((ph) => `${ph.name} (${ph.audiences.map((a) => a.environment.name).join(', ')})`).join(' → ')}</Table.Td>
            <Table.Td>{admin && <Button variant="subtle" color="red" size="compact-sm" onClick={() => run(() => api(`/projects/${project.key}/release-pipelines/${p.key}`, { method: 'DELETE' }), 'Pipeline deleted', pipelines.reload)}>Delete</Button>}</Table.Td></Table.Tr>)}</DataTable>}
      </Panel>
      <Panel flush title={`Holdouts in ${env?.name}`} action={<Button variant="default" onClick={() => setHform({ name: '', amount: '5' })}>New holdout</Button>}>
        {(holdouts.data?.items.length ?? 0) === 0 ? <Empty loading={holdouts.loading}>No holdouts. Add one, then pick it when you create an experiment.</Empty> : <DataTable head={['Holdout', 'Held out', 'Experiments', '']}>
          {holdouts.data!.items.map((h) => <Table.Tr key={h.key}><Table.Td><b>{h.name}</b><Text size="xs" c="dimmed" className="mono">{h.key}</Text></Table.Td><Table.Td>{h.holdoutAmount}%</Table.Td>
            <Table.Td>{h.experiments.map((x: any) => `${x.name} (${x.status.replace('_', ' ')})`).join(', ') || 'None'}</Table.Td>
            <Table.Td>{h.status === 'enabled' ? <Button variant="subtle" size="compact-sm" onClick={() => run(() => api(`/projects/${project.key}/environments/${envKey}/holdouts/${h.key}`, { method: 'PATCH', body: { instructions: [{ kind: 'endHoldout' }] } }), 'Holdout ended', holdouts.reload)}>End</Button> : <Text size="sm" c="dimmed">Ended</Text>}</Table.Td></Table.Tr>)}</DataTable>}
      </Panel>
      <Panel flush title={`Flag health in ${env?.name}`} sub={`${['new', 'active', 'launched', 'inactive'].map((n) => `${counts[n] ?? 0} ${n}`).join(', ')}. Launched and inactive flags are candidates to remove from code.`}>
        <DataTable head={['Flag', 'Status', 'Last evaluated']}>
          {(statuses.data?.items ?? []).filter((s) => s.name === 'launched' || s.name === 'inactive').map((s) => <Table.Tr key={s.key} className="clickable" onClick={() => { location.hash = `#/projects/${project.key}/flags/${s.key}`; }}>
            <Table.Td className="mono">{s.key}</Table.Td><Table.Td><Pill>{s.name}</Pill></Table.Td><Table.Td>{s.lastRequested ? ago(Date.parse(s.lastRequested)) : 'Never'}</Table.Td></Table.Tr>)}
        </DataTable>
      </Panel>

      {pform && <Modal title="New release pipeline" onClose={() => setPform(null)} wide>
        <Stack>
          <TextInput label="Name" data-autofocus value={pform.name} onChange={(e) => setPform({ ...pform, name: e.target.value })} />
          {pform.phases.map((ph, i) => <Group key={i} align="flex-end" className="rule">
            <TextInput label={`Phase ${i + 1}`} value={ph.name} onChange={(e) => setPhase(i, { name: e.target.value })} />
            <MultiSelect label="Environments" style={{ flex: 1 }} miw={180} value={ph.envs} data={project.environments.map((e) => ({ value: e.key, label: e.name }))} onChange={(envs) => setPhase(i, { envs })} />
            <Pick label="Strategy" w={150} value={ph.strategy} onChange={(strategy) => setPhase(i, { strategy })} data={[{ value: 'immediate-rollout', label: 'All at once' }, { value: 'progressive-rollout', label: 'Progressive' }]} />
            <Button variant="subtle" color="red" onClick={() => setPform({ ...pform, phases: pform.phases.filter((_, j) => j !== i) })}>Remove</Button>
          </Group>)}
          <div><Button variant="light" size="xs" onClick={() => setPform({ ...pform, phases: [...pform.phases, { name: `Phase ${pform.phases.length + 1}`, envs: [], strategy: 'immediate-rollout' }] })}>Add phase</Button></div>
        </Stack>
        <Actions><Button variant="default" onClick={() => setPform(null)}>Cancel</Button><Button disabled={!pform.name} onClick={() =>
          run(() => api(`/projects/${project.key}/release-pipelines`, { body: { key: slug(pform.name), name: pform.name, phases: pform.phases.map((ph) => ({ name: ph.name,
            audiences: ph.envs.map((k) => ({ environmentKey: k, name: project.environments.find((e) => e.key === k)?.name ?? k, configuration: { releaseStrategy: ph.strategy } })) })) } }),
          'Pipeline created', () => { setPform(null); pipelines.reload(); })}>Create pipeline</Button></Actions>
      </Modal>}
      {hform && <Modal title={`New holdout in ${env?.name}`} onClose={() => setHform(null)}>
        <SimpleGrid cols={2}>
          <TextInput label="Name" data-autofocus value={hform.name} onChange={(e) => setHform({ ...hform, name: e.target.value })} />
          <TextInput label="Percent held out" value={hform.amount} onChange={(e) => setHform({ ...hform, amount: e.target.value })} />
        </SimpleGrid>
        <Actions><Button variant="default" onClick={() => setHform(null)}>Cancel</Button><Button disabled={!hform.name} onClick={() =>
          run(() => api(`/projects/${project.key}/environments/${envKey}/holdouts`, { body: { key: slug(hform.name), name: hform.name, holdoutamount: hform.amount } }), 'Holdout created', () => { setHform(null); holdouts.reload(); })}>Create holdout</Button></Actions>
      </Modal>}
    </Stack>
  );
}
