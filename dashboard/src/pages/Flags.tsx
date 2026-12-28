import { useEffect, useMemo, useState } from 'react';
import { Anchor, Badge, Button, Box, Checkbox, Group, SegmentedControl, SimpleGrid, Stack, Table, Text, TextInput } from '../kit';
import { ago, api, FlagKind, FlagSummary, fmtValue, Variation } from '../api';
import { canWrite, go, PageProps } from '../nav';
import { Actions, DataTable, Empty, Modal, PageHeader, Pick, Switch, useAsync, useToast, VarBadge } from '../ui';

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
      <form onSubmit={submit}>
        <Stack>
          <SimpleGrid cols={{ base: 1, sm: 2 }}>
            <TextInput label="Name" data-autofocus value={name} onChange={(e) => setName(e.target.value)} required />
            <TextInput label="Key (what your code passes to the SDK)" className="mono" value={key || autoKey} onChange={(e) => setKey(e.target.value)} required />
          </SimpleGrid>
          <TextInput label="Description" value={description} onChange={(e) => setDescription(e.target.value)} />
          <SimpleGrid cols={{ base: 1, sm: 2 }}>
            <Pick label="Type" value={kind} onChange={(v) => setKind(v as FlagKind)} data={[
              { value: 'boolean', label: 'Boolean (true / false)' }, { value: 'string', label: 'String' }, { value: 'number', label: 'Number' }, { value: 'json', label: 'JSON' }]} />
            <TextInput label="Tags (comma separated)" value={tags} onChange={(e) => setTags(e.target.value)} />
          </SimpleGrid>
          {kind !== 'boolean' && (
            <Stack gap="xs">
              <Text fw={600}>Variations</Text>
              {vars.map((v, i) => (
                <Group key={i} wrap="nowrap">
                  <VarBadge i={i} />
                  <TextInput style={{ flex: 1 }} className="mono" aria-label={`Variation ${i + 1}`} value={v} placeholder={kind === 'json' ? '{"enabled": true}' : `Variation ${i + 1}`}
                    onChange={(e) => setVars(vars.map((x, j) => (j === i ? e.target.value : x)))} required />
                  {vars.length > 1 && <Button variant="subtle" color="gray" size="compact-sm" aria-label="Remove variation" onClick={() => setVars(vars.filter((_, j) => j !== i))}>✕</Button>}
                </Group>
              ))}
              <div><Button variant="default" size="xs" onClick={() => setVars([...vars, ''])}>Add variation</Button></div>
              <Text size="sm" c="dimmed">New flags serve variation 1 when on and the last variation when off. Change that per environment afterwards.</Text>
            </Stack>
          )}
          <Group>
            <Checkbox checked={temporary} onChange={(e) => setTemporary(e.currentTarget.checked)} label="Temporary (remove from code later)" />
            <Checkbox checked={clientSide} onChange={(e) => setClientSide(e.currentTarget.checked)} label="Available to browser SDKs" />
            <Checkbox checked={mobile} onChange={(e) => setMobile(e.currentTarget.checked)} label="Available to mobile SDKs" />
          </Group>
        </Stack>
        <Actions><Button variant="default" onClick={onClose}>Cancel</Button><Button type="submit" loading={busy}>Create flag</Button></Actions>
      </form>
    </Modal>
  );
}

function Stat({ label, value, note, on, pick }: { label: string; value: number; note: string; on: boolean; pick: () => void }) {
  return (
    <button type="button" className="stat metric-tab" data-on={on || undefined} aria-pressed={on} onClick={pick}>
      <span className="eyebrow">{label}</span><span className="metric">{value}</span><span className="caption">{note}</span>
    </button>
  );
}

export function FlagsPage({ project, envKey, user }: PageProps) {
  const toast = useToast();
  const flags = useAsync(() => api<{ items: FlagSummary[] }>(`/flags/${project.key}`), [project.key]);
  const [q, setQ] = useState('');
  const [view, setView] = useState('active');
  const [creating, setCreating] = useState(false);
  const [filter, setFilter] = useState<'all' | 'on' | 'changed' | 'temp'>('all');
  const env = project.environments.find((e) => e.key === envKey);
  const showArchived = view === 'archived';
  const list = useMemo(() => (flags.data?.items ?? []).filter((f) =>
    f.archived === showArchived && (filter === 'all' || (filter === 'on' ? f.environments[envKey]?.on : filter === 'temp' ? f.temporary : Date.now() - (f.environments[envKey]?.lastModified ?? 0) < 7 * 86400_000)) && (!q || `${f.key} ${f.name} ${f.tags.join(' ')}`.toLowerCase().includes(q.toLowerCase()))), [flags.data, q, showArchived, filter, envKey]);
  const active = (flags.data?.items ?? []).filter((f) => !f.archived);
  const onCount = active.filter((f) => f.environments[envKey]?.on).length;
  const recent = active.filter((f) => Date.now() - (f.environments[envKey]?.lastModified ?? 0) < 7 * 86400_000).length;

  const toggle = async (f: FlagSummary, on: boolean) => {
    try {
      await api(`/flags/${project.key}/${f.key}/environments/${envKey}/toggle`, { body: { on } });
      toast(`${f.name} turned ${on ? 'on' : 'off'} in ${env?.name}`);
      flags.reload();
    } catch (x: any) { toast(x.message, true); }
  };

  return (
    <Stack gap="lg">
      <PageHeader title="Flags" action={canWrite(user) && <Button onClick={() => setCreating(true)}>New flag</Button>} />
      <SimpleGrid cols={{ base: 2, md: 4 }} mx={-16}>
        <Stat label="Flags" value={active.length} note="in this project" on={filter === 'all'} pick={() => setFilter('all')} />
        <Stat label="On" value={onCount} note={`${active.length - onCount} off in ${env?.name}`} on={filter === 'on'} pick={() => setFilter('on')} />
        <Stat label="Changed this week" value={recent} note={`in ${env?.name}`} on={filter === 'changed'} pick={() => setFilter('changed')} />
        <Stat label="Temporary" value={active.filter((f) => f.temporary).length} note="remove from code later" on={filter === 'temp'} pick={() => setFilter('temp')} />
      </SimpleGrid>
      <Box>
        <Group gap={8} mb={12}>
          <TextInput w={320} aria-label="Search flags" placeholder="Search by key, name or tag" value={q} onChange={(e) => setQ(e.target.value)} />
          <SegmentedControl value={view} onChange={setView} data={[{ value: 'active', label: 'Active' }, { value: 'archived', label: 'Archived' }]} />
        </Group>
        {flags.error && <Empty>{flags.error}</Empty>}
        {!flags.error && list.length === 0 && <Empty loading={flags.loading}>{q || filter !== 'all' ? 'No flags match.' : showArchived ? 'No archived flags.' : 'No flags yet. Create one to get started.'}</Empty>}
        {list.length > 0 && (
          <DataTable head={['Flag', 'Type', 'Targeting', 'Changed', env?.name]}>
            {list.map((f) => {
              const s = f.environments[envKey];
              return (
                <Table.Tr key={f.key} className="clickable" onClick={() => go(`/projects/${project.key}/flags/${f.key}`)}>
                  <Table.Td>
                    <Group gap={6}><Anchor fw={600} c="var(--fg)" href={`#/projects/${project.key}/flags/${f.key}`}>{f.name}</Anchor>
                      {f.tags.map((t) => <Badge key={t} variant="outline" color="gray" size="sm">{t}</Badge>)}</Group>
                    <Text size="xs" c="dimmed" className="mono">{f.key}</Text>
                  </Table.Td>
                  <Table.Td><Text size="sm">{f.kind}</Text><Text size="xs" c="dimmed">{f.variations.slice(0, 3).map((v) => fmtValue(v.value)).join(' · ')}{f.variations.length > 3 ? ' …' : ''}</Text></Table.Td>
                  <Table.Td><Text size="sm" c="dimmed">{s ? `${s.rules} rule${s.rules === 1 ? '' : 's'}, ${s.targets} target${s.targets === 1 ? '' : 's'}` : '—'}</Text></Table.Td>
                  <Table.Td><Text size="sm" c="dimmed">{s ? ago(s.lastModified) : ''}</Text></Table.Td>
                  <Table.Td onClick={(e) => e.stopPropagation()}>{s && !f.archived && (
                    <Group gap="xs" wrap="nowrap"><Switch label={`Turn ${f.key} ${s.on ? 'off' : 'on'}`} on={s.on} disabled={!canWrite(user)} onChange={(v) => toggle(f, v)} />
                      <Text size="sm" fw={600} c={s.on ? 'teal' : 'dimmed'}>{s.on ? 'On' : 'Off'}</Text></Group>)}</Table.Td>
                </Table.Tr>
              );
            })}
          </DataTable>
        )}
      </Box>
      {creating && <NewFlag project={project.key} onClose={() => setCreating(false)} onCreated={(k) => { setCreating(false); go(`/projects/${project.key}/flags/${k}`); }} />}
    </Stack>
  );
}
