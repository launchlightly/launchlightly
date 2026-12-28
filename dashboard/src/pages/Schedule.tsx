import { Button, Group, Table, Text, TextInput } from '@mantine/core';
import { DataTable, Panel, Pick, Pill, useAsync, useToast } from '../ui';
import { useState } from 'react';
import { api, fmtDate } from '../api';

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
    <Panel title="Scheduled changes">
      {!readOnly && <form onSubmit={add}>
        <Group>
          <Pick aria-label="Scheduled action" w={140} value={action} onChange={(v) => setAction(v as any)} data={[{ value: 'turnFlagOn', label: 'Turn on' }, { value: 'turnFlagOff', label: 'Turn off' }]} />
          <TextInput type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} required aria-label="When" />
          <TextInput aria-label="Schedule comment" placeholder="Comment (optional)" value={comment} onChange={(e) => setComment(e.target.value)} />
          <Button type="submit" variant="default">Schedule</Button>
        </Group>
      </form>}
      {items.length === 0 && <Text size="sm" c="dimmed">Nothing scheduled.</Text>}
      {items.length > 0 && <DataTable min={480}>{items.map((s) => (
        <Table.Tr key={s._id}>
          <Table.Td>{fmtDate(s.executionDate)}</Table.Td>
          <Table.Td>{s.instructions.map((i: any) => i.kind === 'turnFlagOn' ? 'Turn on' : i.kind === 'turnFlagOff' ? 'Turn off' : i.kind).join(', ')}{s.comment && <Text span c="dimmed"> · {s.comment}</Text>}</Table.Td>
          <Table.Td><Pill on={s.status === 'done'}>{s.status}</Pill>{s.result && <Text size="sm" c="red">{s.result}</Text>}</Table.Td>
          <Table.Td>{s.status === 'pending' && !readOnly && <Button variant="subtle" color="gray" size="compact-sm" onClick={async () => { await api(`${base}/${s._id}`, { method: 'DELETE' }); list.reload(); }}>Cancel</Button>}</Table.Td>
        </Table.Tr>
      ))}</DataTable>}
    </Panel>
  );
}
