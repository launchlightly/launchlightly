import { Badge, Button, Group, Progress, SimpleGrid, Stack, Table, Tabs, Text, TextInput, Title } from '@mantine/core';
import { DataTable, Dot, Empty, Json, PageHeader, Panel, useAsync, varColor } from '../ui';
import { useEffect, useRef, useState } from 'react';
import { ago, api, FlagSummary, fmtDate, fmtValue } from '../api';
import { PageProps } from '../nav';

type FlagStats = Record<string, { total: number; byVariation: Record<string, number>; lastEvaluated: number | null }>;

function SplitBar({ by, total }: { by: Record<string, number>; total: number }) {
  return (
    <Progress.Root size="md" radius="xl" miw={120} transitionDuration={400}>
      {Object.entries(by).map(([v, n]) => <Progress.Section key={v} title={`Variation ${Number(v) + 1}: ${n}`} value={(n / Math.max(total, 1)) * 100} color={Number(v) < 0 ? 'gray' : varColor(Number(v))} />)}
    </Progress.Root>
  );
}

function Evaluations({ project, envKey }: { project: string; envKey: string }) {
  const stats = useAsync(() => api<{ items: FlagStats }>(`/insights/${project}/${envKey}/flags?days=7`), [project, envKey]);
  const flags = useAsync(() => api<{ items: FlagSummary[] }>(`/flags/${project}`), [project]);
  const items = (flags.data?.items ?? []).filter((f) => !f.archived);
  const s = stats.data?.items ?? {};
  const stale = items.filter((f) => !s[f.key]?.lastEvaluated || Date.now() - s[f.key].lastEvaluated! > 7 * 86400_000);
  return (
    <Stack>
      {stale.length > 0 && <Text size="sm" c="dimmed">{stale.length} flag{stale.length === 1 ? '' : 's'} had no evaluations in this environment in the last 7 days, so they may be safe to remove from code.</Text>}
      <Panel flush>
        <DataTable head={['Flag', 'Evaluations, 7 days', 'Split by variation', 'Last evaluated']}>
          {items.map((f) => (
            <Table.Tr key={f.key} className="clickable" onClick={() => { location.hash = `/projects/${project}/flags/${f.key}`; }}>
              <Table.Td><b>{f.name}</b><Text size="xs" c="dimmed" className="mono">{f.key}</Text></Table.Td>
              <Table.Td>{(s[f.key]?.total ?? 0).toLocaleString()}</Table.Td>
              <Table.Td>{s[f.key] ? <SplitBar by={s[f.key].byVariation} total={s[f.key].total} /> : <Text size="sm" c="dimmed">none</Text>}</Table.Td>
              <Table.Td><Text size="sm" c="dimmed">{s[f.key]?.lastEvaluated ? ago(s[f.key].lastEvaluated!) : 'never'}</Text></Table.Td>
            </Table.Tr>
          ))}
        </DataTable>
      </Panel>
      <Text size="sm" c="dimmed">Counts come from the summary events SDKs send, grouped by hour. A grey part of a bar means the SDK served its fallback value.</Text>
    </Stack>
  );
}

function Contexts({ project, envKey }: { project: string; envKey: string }) {
  const [q, setQ] = useState('');
  const [query, setQuery] = useState('');
  const list = useAsync(() => api<{ items: any[] }>(`/contexts/${project}/${envKey}?q=${encodeURIComponent(query)}`), [project, envKey, query]);
  const [open, setOpen] = useState<{ kind: string; key: string } | null>(null);
  const detail = useAsync(() => (open ? api<any>(`/contexts/${project}/${envKey}/${encodeURIComponent(open.kind)}/${encodeURIComponent(open.key)}/flags`) : Promise.resolve(null)), [open?.kind, open?.key, envKey]);
  return (
    <Stack>
      <form onSubmit={(e) => { e.preventDefault(); setQuery(q); }}>
        <Group wrap="nowrap"><TextInput style={{ flex: 1 }} aria-label="Search contexts" placeholder="Search by key or name" value={q} onChange={(e) => setQ(e.target.value)} /><Button type="submit" variant="default">Search</Button></Group>
      </form>
      <SimpleGrid cols={{ base: 1, md: 2 }}>
        <Panel flush>
          {(list.data?.items.length ?? 0) === 0 && <Empty loading={list.loading}>No contexts recorded yet. Contexts are recorded when EVENTS_MODE is “full”.</Empty>}
          {(list.data?.items.length ?? 0) > 0 && <DataTable min={320}>{list.data!.items.map((x) => (
            <Table.Tr key={`${x.kind}:${x.key}`} className="clickable" onClick={() => setOpen({ kind: x.kind, key: x.key })}>
              <Table.Td><b>{x.name ?? x.key}</b><Text size="xs" c="dimmed" className="mono">{x.kind}: {x.key}</Text></Table.Td><Table.Td><Text size="sm" c="dimmed">{ago(x.lastSeen)}</Text></Table.Td>
            </Table.Tr>
          ))}</DataTable>}
        </Panel>
        <Panel>
          {!open && <Text c="dimmed">Pick a context to see what every flag serves it right now.</Text>}
          {open && detail.data && <Stack className="page" key={`${open.kind}:${open.key}`}>
            <Title order={3}>{open.kind}: {open.key}</Title>
            <Json value={detail.data.context} />
            <DataTable min={320}>{Object.entries<any>(detail.data.flags).map(([k, v]) => (
              <Table.Tr key={k}><Table.Td className="mono">{k}</Table.Td><Table.Td className="mono">{fmtValue(v.value)}</Table.Td><Table.Td><Text size="sm" c="dimmed">{v.reason?.kind}</Text></Table.Td></Table.Tr>
            ))}</DataTable>
          </Stack>}
        </Panel>
      </SimpleGrid>
    </Stack>
  );
}

function Sdks({ project, envKey }: { project: string; envKey: string }) {
  const list = useAsync(() => api<{ items: any[] }>(`/sdks/${project}/${envKey}`), [project, envKey]);
  return (
    <Panel flush>
      {(list.data?.items.length ?? 0) === 0 && <Empty loading={list.loading}>No SDKs have reported in the last 30 days. SDKs report through diagnostic events.</Empty>}
      {(list.data?.items.length ?? 0) > 0 && <DataTable head={['SDK', 'Type', 'Platform', 'First seen', 'Last seen']}>
        {list.data!.items.map((s) => (
          <Table.Tr key={s.id}><Table.Td><b>{s.sdk}</b> <Text span c="dimmed">{s.version}</Text></Table.Td><Table.Td>{s.source}</Table.Td><Table.Td>{s.platform}</Table.Td>
            <Table.Td><Text size="sm" c="dimmed">{fmtDate(s.firstSeen)}</Text></Table.Td><Table.Td><Text size="sm" c="dimmed">{ago(s.lastSeen)}</Text></Table.Td></Table.Tr>
        ))}
      </DataTable>}
    </Panel>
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
    <Stack>
      <Text size="sm" c="dimmed">Events arrive while this page is open. {mode && mode !== 'full' && <b>EVENTS_MODE is “{mode}”: set it to “full” to see live events.</b>}</Text>
      <Panel flush>
        {events.length === 0 && <Empty>Waiting for events…</Empty>}
        {events.length > 0 && <DataTable>{events.map((e) => (
          <Table.Tr key={e.seq}>
            <Table.Td w={110}><Text size="sm" c="dimmed">{new Date(e.at).toLocaleTimeString()}</Text></Table.Td>
            <Table.Td><Group gap={4}><Badge variant="light">{e.event.kind}</Badge>{e.event._source && <Badge variant="outline" color="gray">{e.event._source}</Badge>}</Group></Table.Td>
            <Table.Td className="mono">{e.event.key ?? (e.event.features ? Object.keys(e.event.features).join(', ') : e.event.context?.key ?? '')}</Table.Td>
          </Table.Tr>
        ))}</DataTable>}
      </Panel>
    </Stack>
  );
}

function CustomEvents({ project, envKey }: { project: string; envKey: string }) {
  const list = useAsync(() => api<{ items: any[] }>(`/insights/${project}/${envKey}/events`), [project, envKey]);
  return (
    <Panel flush>
      {(list.data?.items.length ?? 0) === 0 && <Empty loading={list.loading}>No custom events in the last 7 days. Send them with the SDK's track().</Empty>}
      {(list.data?.items.length ?? 0) > 0 && <DataTable head={['Event key', 'Count, 7 days', 'Sum of values', 'Last seen']}>
        {list.data!.items.map((x) => <Table.Tr key={x.key}><Table.Td className="mono">{x.key}</Table.Td><Table.Td>{x.count.toLocaleString()}</Table.Td><Table.Td>{x.sum}</Table.Td><Table.Td><Text size="sm" c="dimmed">{ago(x.lastSeen)}</Text></Table.Td></Table.Tr>)}
      </DataTable>}
    </Panel>
  );
}

export function InsightsPage({ project, envKey }: PageProps) {
  const [tab, setTab] = useState<'evaluations' | 'contexts' | 'sdks' | 'live' | 'events'>('evaluations');
  const env = project.environments.find((e) => e.key === envKey);
  const tabs: [typeof tab, string][] = [['evaluations', 'Evaluations'], ['contexts', 'Contexts'], ['sdks', 'Connected SDKs'], ['live', 'Live events'], ['events', 'Custom events']];
  return (
    <Stack gap="lg">
      <PageHeader title="Insights" sub={<>What SDKs report in <Dot color={env?.color} /> {env?.name}</>} />
      <Tabs value={tab} onChange={(v) => v && setTab(v as typeof tab)}>
        <Tabs.List mb="md">{tabs.map(([k, l]) => <Tabs.Tab key={k} value={k}>{l}</Tabs.Tab>)}</Tabs.List>
        <div className="page" key={tab}>
          {tab === 'evaluations' && <Evaluations project={project.key} envKey={envKey} />}
          {tab === 'contexts' && <Contexts project={project.key} envKey={envKey} />}
          {tab === 'sdks' && <Sdks project={project.key} envKey={envKey} />}
          {tab === 'live' && <Live project={project.key} envKey={envKey} />}
          {tab === 'events' && <CustomEvents project={project.key} envKey={envKey} />}
        </div>
      </Tabs>
    </Stack>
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
    <Panel title="Evaluations per day, last 14 days" action={<Text size="sm" c="dimmed">{total.toLocaleString()} in total</Text>}>
      <svg viewBox="0 0 700 180" role="img" aria-label={`Evaluations per day for ${flagKey}`} style={{ width: '100%', height: 180 }}>
        {days.map((d, i) => {
          let y = 160;
          return (
            <g key={d.day}>
              {Object.entries(d.by).map(([v, n]) => {
                const h = (n / max) * 140;
                y -= h;
                return <rect key={v} className="bar" x={i * 50 + 8} y={y} width={34} height={h} rx={3} fill={Number(v) < 0 ? 'var(--mantine-color-gray-5)' : varColor(Number(v))}><title>{`${d.day} variation ${Number(v) + 1}: ${n}`}</title></rect>;
              })}
              <text x={i * 50 + 25} y={176} fontSize="10" textAnchor="middle" fill="var(--mantine-color-dimmed)">{d.day.slice(5)}</text>
            </g>
          );
        })}
      </svg>
      <Group>{variations.map((v, i) => <Group key={i} gap={6}><Dot color={varColor(i)} /><Text size="sm">{v.name ?? fmtValue(v.value)}</Text></Group>)}</Group>
    </Panel>
  );
}
