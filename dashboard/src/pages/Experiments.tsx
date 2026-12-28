import { Button, Checkbox, Group, Progress, Radio, SimpleGrid, Stack, Table, Tabs, Text, TextInput } from '@mantine/core';
import { Actions, DataTable, Dot, Empty, Modal, PageHeader, Panel, Pick, Pill, useAsync, useToast, varColor } from '../ui';
import { useState } from 'react';
import { ago, api, FlagSummary, fmtValue } from '../api';
import { canWrite, PageProps } from '../nav';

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
      <Stack>
        <SimpleGrid cols={2}>
          <TextInput label="Name" data-autofocus value={m.name} onChange={(e) => setM({ ...m, name: e.target.value })} />
          <Pick label="Kind" value={m.kind} onChange={(kind) => setM({ ...m, kind })} data={[{ value: 'custom', label: 'Custom event (track() in code)' }, { value: 'pageview', label: 'Page view (browser)' }, { value: 'click', label: 'Click (browser)' }]} />
        </SimpleGrid>
        {m.kind === 'custom' && <SimpleGrid cols={2}>
          <TextInput label="Event key" className="mono" value={m.eventKey} onChange={(e) => setM({ ...m, eventKey: e.target.value })} />
          <Pick label="Measures" value={m.isNumeric ? 'n' : 'c'} onChange={(v) => setM({ ...m, isNumeric: v === 'n' })} data={[{ value: 'c', label: 'Conversion (did it happen)' }, { value: 'n', label: 'Numeric value (average of metric values)' }]} />
        </SimpleGrid>}
        {m.kind !== 'custom' && <SimpleGrid cols={2}>
          <Pick label="URL match" value={m.urlKind} onChange={(urlKind) => setM({ ...m, urlKind })} data={[{ value: 'substring', label: 'contains' }, { value: 'exact', label: 'is exactly' }, { value: 'canonical', label: 'is (ignoring query)' }, { value: 'regex', label: 'matches regex' }]} />
          <TextInput label="URL" value={m.url} onChange={(e) => setM({ ...m, url: e.target.value })} />
        </SimpleGrid>}
        {m.kind === 'click' && <TextInput label="CSS selector" className="mono" value={m.selector} onChange={(e) => setM({ ...m, selector: e.target.value })} placeholder=".buy-button" />}
        <Pick label="Better when" value={m.successCriteria} onChange={(successCriteria) => setM({ ...m, successCriteria })} data={[{ value: 'HigherThanBaseline', label: 'higher' }, { value: 'LowerThanBaseline', label: 'lower' }]} />
      </Stack>
      <Actions><Button variant="default" onClick={onClose}>Cancel</Button><Button disabled={!m.name} onClick={save}>Create metric</Button></Actions>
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
      <Stack>
        <SimpleGrid cols={{ base: 1, sm: 2 }}>
          <TextInput label="Name" data-autofocus value={x.name} onChange={(e) => setX({ ...x, name: e.target.value })} />
          <TextInput label="Hypothesis" value={x.hypothesis} onChange={(e) => setX({ ...x, hypothesis: e.target.value })} />
          <Pick label="Flag" placeholder="Choose a flag…" value={x.flagKey || null} data={(flags.data?.items ?? []).filter((f) => !f.archived).map((f) => ({ value: f.key, label: f.name }))}
            onChange={(flagKey) => { setX({ ...x, flagKey, ruleId: 'fallthrough' }); setAlloc({}); }} />
          <Pick label="Runs on" value={x.ruleId} onChange={(ruleId) => setX({ ...x, ruleId })}
            data={[{ value: 'fallthrough', label: 'Default rule' }, ...rules.map((r, i) => ({ value: r.id, label: `Rule ${i + 1}${r.description ? `: ${r.description}` : ''}` }))]} />
        </SimpleGrid>
        {flag && <Panel title="Treatments" sub="Traffic left over gets the baseline and is not counted.">
          {flag.variations.map((v, i) => (
            <Group key={i} wrap="nowrap">
              <Dot color={varColor(i)} /><Text style={{ flex: 1 }}>{v.name || fmtValue(v.value)}</Text>
              <TextInput type="number" min={0} max={100} w={90} rightSection="%" aria-label={`Allocation for ${fmtValue(v.value)}`} value={alloc[i] ?? 0} onChange={(e) => setAlloc({ ...alloc, [i]: Number(e.target.value) })} />
              <Radio name="baseline" label="baseline" checked={baseline === i} onChange={() => setBaseline(i)} />
            </Group>))}
        </Panel>}
        <Checkbox.Group label="Metrics (the first one you tick is the primary metric)" value={x.metrics} onChange={(v) => setX({ ...x, metrics: v })}>
          <Group mt="xs">{metrics.map((m) => <Checkbox key={m.key} value={m.key} label={m.name} />)}</Group>
        </Checkbox.Group>
        {metrics.length === 0 && <Text size="sm" c="dimmed">Create a metric first.</Text>}
      </Stack>
      <Actions><Button variant="default" onClick={onClose}>Cancel</Button><Button disabled={!x.name || !flag || !x.metrics.length} onClick={save}>Create experiment</Button></Actions>
    </Modal>
  );
}

function Results({ project, envKey, x, metrics }: { project: string; envKey: string; x: Experiment; metrics: Metric[] }) {
  const [metric, setMetric] = useState(x.primaryMetric);
  const res = useAsync(() => api<{ treatments: Arm[]; metric: Metric }>(`/projects/${project}/environments/${envKey}/experiments/${x.key}/results?metric=${metric}`), [x.key, metric, x.iteration, x.status]);
  const m = res.data?.metric;
  return (
    <Stack>
      <Group align="flex-end"><Pick label="Metric" value={metric} onChange={setMetric} data={x.metrics.map((k) => ({ value: k, label: `${metrics.find((mm) => mm.key === k)?.name ?? k}${k === x.primaryMetric ? ' (primary)' : ''}` }))} />
        <Button variant="subtle" onClick={res.reload}>Refresh</Button></Group>
      <DataTable head={['Treatment', 'Exposed', m?.isNumeric ? 'Mean' : 'Conversion rate', 'Change vs baseline (90% interval)', 'Chance to beat baseline', 'Chance to be best']}>
        {(res.data?.treatments ?? []).map((t) => (
          <Table.Tr key={t.variation}>
            <Table.Td><Group gap={6} wrap="nowrap"><Dot color={varColor(t.variation)} /><b>{t.name}</b>{t.baseline && <Text size="xs" c="dimmed">baseline</Text>}</Group></Table.Td>
            <Table.Td>{t.exposures.toLocaleString()}</Table.Td>
            <Table.Td>{m?.isNumeric ? (t.mean === null ? '–' : `${t.mean.toFixed(2)} ${m.unit}`) : `${pct(t.conversionRate)} (${t.conversions})`}</Table.Td>
            <Table.Td>{t.relativeDifference ? `${pct(t.relativeDifference.median)} (${pct(t.relativeDifference.lower)} to ${pct(t.relativeDifference.upper)})` : '–'}</Table.Td>
            <Table.Td>{pct(t.probabilityToBeatBaseline, 0)}</Table.Td>
            <Table.Td><b>{pct(t.probabilityToBeBest, 0)}</b><Progress mt={4} size="sm" value={(t.probabilityToBeBest ?? 0) * 100} color={varColor(t.variation)} transitionDuration={500} /></Table.Td>
          </Table.Tr>))}
      </DataTable>
      <Text size="sm" c="dimmed">Bayesian results. Conversion metrics count contexts that converted after being exposed; numeric metrics average the values of contexts that sent the event.</Text>
    </Stack>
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
    <Stack gap="lg">
      <PageHeader title="Experiments" sub={<>Measure what a flag change does in <Dot color={env?.color} /> {env?.name}.</>}
        action={canWrite(user) && <Button onClick={() => setCreating(tab === 'metrics' ? 'metric' : 'experiment')}>{tab === 'metrics' ? 'New metric' : 'New experiment'}</Button>} />
      <Tabs value={tab} onChange={(v) => v && setTab(v as typeof tab)}>
        <Tabs.List><Tabs.Tab value="experiments">Experiments</Tabs.Tab><Tabs.Tab value="metrics">Metrics</Tabs.Tab></Tabs.List>
      </Tabs>
      <div className="page" key={tab}>
        {tab === 'metrics' && <Panel flush>
          {(metrics.data?.items.length ?? 0) === 0 ? <Empty loading={metrics.loading}>No metrics yet.</Empty> : <DataTable head={['Metric', 'Kind', 'Measures', 'Better when']}>
            {metrics.data!.items.map((m) => <Table.Tr key={m.key}><Table.Td><b>{m.name}</b><Text size="xs" c="dimmed" className="mono">{m.key}</Text></Table.Td>
              <Table.Td>{m.kind === 'custom' ? <>track(<span className="mono">{m.eventKey}</span>)</> : m.kind === 'pageview' ? 'Page view' : <>Click on <span className="mono">{m.selector}</span></>}</Table.Td>
              <Table.Td>{m.isNumeric ? `Average value${m.unit ? ` (${m.unit})` : ''}` : 'Conversion'}</Table.Td>
              <Table.Td>{m.successCriteria === 'LowerThanBaseline' ? 'lower' : 'higher'}</Table.Td></Table.Tr>)}
          </DataTable>}
        </Panel>}
        {tab === 'experiments' && <Panel flush>
          {(xs.data?.items.length ?? 0) === 0 ? <Empty loading={xs.loading}>No experiments in this environment yet.</Empty> : <DataTable head={['Experiment', 'Flag', 'Status', '']}>
            {xs.data!.items.map((x) => <Table.Tr key={x.key} className="clickable" onClick={() => setOpen(x.key)}>
              <Table.Td><b>{x.name}</b><Text size="sm" c="dimmed">{x.hypothesis}</Text></Table.Td>
              <Table.Td className="mono">{x.flagKey}</Table.Td>
              <Table.Td><Pill on={x.status === 'running'}>{x.status === 'running' ? `Running, iteration ${x.iteration}` : x.status === 'stopped' ? 'Stopped' : 'Not started'}</Pill>
                {x.startedAt && <Text size="xs" c="dimmed">started {ago(x.startedAt)}</Text>}</Table.Td>
              <Table.Td>{canWrite(user) && <Button size="xs" variant="light" onClick={(e) => { e.stopPropagation(); act(x, x.status === 'running' ? 'stop' : 'start'); }}>{x.status === 'running' ? 'Stop' : 'Start'}</Button>}</Table.Td>
            </Table.Tr>)}
          </DataTable>}
        </Panel>}
      </div>
      {current && <Modal title={current.name} onClose={() => setOpen('')} wide>
        <Text c="dimmed" mb="sm">{current.hypothesis}</Text>
        {current.iteration > 0 ? <Results project={project.key} envKey={envKey} x={current} metrics={metrics.data?.items ?? []} /> : <Text>Start the experiment to see results.</Text>}
        <Actions>
          {canWrite(user) && current.status === 'running' && current.treatments.map((t) => <Button key={t.variation} variant="light" onClick={() => act(current, 'stop', t.variation)}>Ship {t.name}</Button>)}
          <Button variant="default" onClick={() => setOpen('')}>Close</Button>
        </Actions>
      </Modal>}
      {creating === 'metric' && <MetricForm project={project.key} onClose={() => setCreating('')} onSaved={() => { setCreating(''); metrics.reload(); }} />}
      {creating === 'experiment' && <ExperimentForm project={project.key} envKey={envKey} metrics={metrics.data?.items ?? []} onClose={() => setCreating('')} onSaved={() => { setCreating(''); xs.reload(); }} />}
    </Stack>
  );
}
