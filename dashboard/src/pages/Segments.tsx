import { ActionIcon, Button, Checkbox, Fieldset, FileInput, Group, SimpleGrid, Stack, Table, Text, TextInput, Title } from '../kit';
import { Actions, DataTable, Dot, Empty, ListInput, Modal, PageHeader, Panel, Pick, Pill, useAsync, useToast } from '../ui';
import { useEffect, useState } from 'react';
import { ago, api, Clause, OPERATORS, Segment } from '../api';
import { canWrite, PageProps } from '../nav';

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
    <Panel title="Members" sub={`${segment.unboundedContextKind ?? 'user'} keys · ${sample.data?.totalCount ?? counts.included} included`}
      action={<Button component="a" variant="subtle" size="xs" href={`/api/v2${base}/export`} download>Download CSV</Button>}>
      {!readOnly && <>
        <Group grow align="flex-end">
          <FileInput label="Upload a CSV (first column is the key)" placeholder="Choose a file" accept=".csv,text/csv,text/plain" disabled={busy} onChange={(f) => f && upload(f)} />
          <Pick label="Mode" value={mode} onChange={(v) => setMode(v as any)} data={[{ value: 'merge', label: 'Add to current members' }, { value: 'replace', label: 'Replace every member' }]} />
        </Group>
        <ListInput label="Keys to add or remove" value={keys} onChange={setKeys} placeholder="key-1, key-2" />
        <Group gap="xs">
          <Button size="xs" variant="default" disabled={busy || !keys.length} onClick={() => change('add')}>Include</Button>
          <Button size="xs" variant="default" disabled={busy || !keys.length} onClick={() => change('add', true)}>Exclude</Button>
          <Button size="xs" variant="default" disabled={busy || !keys.length} onClick={() => change('remove')}>Remove from included</Button>
          <Button size="xs" variant="default" disabled={busy || !keys.length} onClick={() => change('remove', true)}>Remove from excluded</Button>
        </Group>
      </>}
      <Group>
        <TextInput aria-label="Check a key" placeholder="Check a key" value={lookup} onChange={(e) => setLookup(e.target.value)} />
        <Button variant="default" disabled={!lookup} onClick={async () => {
          const m = await api<{ included: boolean; excluded: boolean }>(`${base}/contexts/${encodeURIComponent(lookup)}`);
          setFound(m.included ? `${lookup} is included` : m.excluded ? `${lookup} is excluded` : `${lookup} is not listed`);
        }}>Check</Button>
        {found && <Text size="sm">{found}</Text>}
      </Group>
      {(sample.data?.items.length ?? 0) > 0 && <Text size="sm" c="dimmed" className="mono">First keys: {sample.data!.items.join(', ')}{(sample.data!.totalCount > 20) ? ', …' : ''}</Text>}
    </Panel>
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
      <Fieldset variant="unstyled" disabled={readOnly} m={0} p={0}>
        <Stack>
          <SimpleGrid cols={{ base: 1, sm: 2 }}>
            <TextInput label="Name" value={name} onChange={(e) => setName(e.target.value)} data-autofocus />
            <TextInput label="Key" className="mono" value={segment?.key ?? (key || autoKey)} disabled={!!segment} onChange={(e) => setKey(e.target.value)} />
          </SimpleGrid>
          <TextInput label="Description" value={description} onChange={(e) => setDescription(e.target.value)} />
          {!segment && <Group>
            <Checkbox checked={unbounded} onChange={(e) => setUnbounded(e.currentTarget.checked)} label="Big segment: members come from a file or the API (up to tens of thousands of keys)" />
            {unbounded && <TextInput label="Context kind" w={160} value={kind} onChange={(e) => setKind(e.target.value)} />}
          </Group>}
          {!unbounded && <SimpleGrid cols={{ base: 1, sm: 2 }}>
            <ListInput label="Always included (user keys)" value={included} onChange={setIncluded} placeholder="user-1, user-2" />
            <ListInput label="Always excluded (user keys)" value={excluded} onChange={setExcluded} />
          </SimpleGrid>}
          {segment?.unbounded && <BigMembers project={project} envKey={envKey} segment={segment} readOnly={readOnly} onChanged={() => {}} />}
          {!segment && unbounded && <Text size="sm" c="dimmed">Save the segment, then open it to upload members.</Text>}
          <Group justify="space-between">
            <Title order={3}>Rules</Title>
            {!readOnly && <Button variant="light" size="xs" onClick={() => setRules([...rules, { id: crypto.randomUUID(), clauses: [blankClause()] }])}>+ Add rule</Button>}
          </Group>
          {rules.length === 0 && <Text size="sm" c="dimmed">No rules. Contexts not listed above are not in the segment.</Text>}
          {rules.map((r, i) => (
            <Stack className="rule page" gap="xs" key={r.id}>
              {r.clauses.map((cl, ci) => {
                const numeric = OPERATORS.find((o) => o.op === cl.op)?.numeric;
                const upd = (nc: Clause) => setRule(i, { ...r, clauses: r.clauses.map((x, k) => (k === ci ? nc : x)) });
                return (
                  <Group key={ci} gap="xs" align="center">
                    <Text size="xs" fw={700} c="dimmed" w={34}>{ci ? 'AND' : 'IF'}</Text>
                    <TextInput w={90} aria-label="Context kind" value={cl.contextKind ?? 'user'} onChange={(e) => upd({ ...cl, contextKind: e.target.value })} />
                    <TextInput w={110} aria-label="Attribute" value={cl.op === 'segmentMatch' ? '' : cl.attribute} disabled={cl.op === 'segmentMatch'} onChange={(e) => upd({ ...cl, attribute: e.target.value })} />
                    <Pick w={160} aria-label="Operator" value={cl.op} onChange={(op) => upd({ ...cl, op, attribute: op === 'segmentMatch' ? 'segmentMatch' : cl.attribute === 'segmentMatch' ? 'key' : cl.attribute })} data={OPERATORS.map((o) => ({ value: o.op, label: o.label }))} />
                    <div style={{ flex: '1 1 160px' }}><ListInput value={cl.values.map(String)} onChange={(vs) => upd({ ...cl, values: numeric ? vs.map(Number) : vs })} placeholder={cl.op === 'segmentMatch' ? 'segment keys' : 'values'} /></div>
                    <Checkbox label="not" checked={!!cl.negate} onChange={(e) => upd({ ...cl, negate: e.currentTarget.checked })} />
                    <ActionIcon variant="subtle" color="gray" aria-label="Remove condition" onClick={() => setRule(i, { ...r, clauses: r.clauses.filter((_, k) => k !== ci) })}>✕</ActionIcon>
                  </Group>
                );
              })}
              <Group>
                <Button variant="subtle" size="compact-sm" onClick={() => setRule(i, { ...r, clauses: [...r.clauses, blankClause()] })}>+ Add condition</Button>
                <Checkbox label="Only a percentage of matches" checked={r.weight !== undefined && r.weight !== null}
                  onChange={(e) => setRule(i, e.currentTarget.checked ? { ...r, weight: 50000, bucketBy: 'key' } : { id: r.id, clauses: r.clauses })} />
                {r.weight !== undefined && r.weight !== null && <TextInput type="number" aria-label="Percentage" w={90} min={0} max={100} rightSection="%" value={r.weight / 1000}
                  onChange={(e) => setRule(i, { ...r, weight: Math.round(Number(e.target.value) * 1000) })} />}
                <Button variant="subtle" color="red" size="compact-sm" onClick={() => setRules(rules.filter((_, j) => j !== i))}>Delete rule</Button>
              </Group>
            </Stack>
          ))}
        </Stack>
      </Fieldset>
      <Actions>
        <Button variant="default" onClick={onClose}>Close</Button>
        {!readOnly && <Button loading={busy} disabled={!name} onClick={save}>Save segment</Button>}
      </Actions>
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
    <Stack gap="lg">
      <PageHeader title="Segments" sub={<>Reusable groups of contexts in <Dot color={env?.color} /> {env?.name}. Use them in flag rules with “is in segment”.</>}
        action={canWrite(user) && <Button onClick={() => setEditing('new')}>New segment</Button>} />
      <Panel flush>
        {(segs.data?.items.length ?? 0) === 0 && <Empty loading={segs.loading}>No segments in this environment yet.</Empty>}
        {(segs.data?.items.length ?? 0) > 0 && <DataTable head={['Segment', 'Included', 'Rules', 'Changed', '']}>
          {segs.data!.items.map((s) => (
            <Table.Tr key={s.key} className="clickable" onClick={() => setEditing(s)}>
              <Table.Td><b>{s.name}</b><Text size="xs" c="dimmed" className="mono">{s.key}</Text></Table.Td>
              <Table.Td>{s.unbounded ? <>{(s.memberCount ?? 0).toLocaleString()} keys <Pill>big</Pill></> : <>{s.included.length} keys{s.excluded.length ? `, ${s.excluded.length} excluded` : ''}</>}</Table.Td>
              <Table.Td>{s.rules.length}</Table.Td>
              <Table.Td><Text size="sm" c="dimmed">{ago(s.updatedAt)}</Text></Table.Td>
              <Table.Td>{canWrite(user) && <Button variant="subtle" color="red" size="compact-sm" onClick={(e) => { e.stopPropagation(); remove(s); }}>Delete</Button>}</Table.Td>
            </Table.Tr>
          ))}
        </DataTable>}
      </Panel>
      {editing && <SegmentEditor project={project.key} envKey={envKey} segment={editing === 'new' ? null : editing} readOnly={!canWrite(user)}
        onClose={() => setEditing(null)} onSaved={() => { setEditing(null); segs.reload(); }} />}
    </Stack>
  );
}
