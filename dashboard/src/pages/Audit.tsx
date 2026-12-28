import { Button, Group, SimpleGrid, Stack, Table, Text } from '@mantine/core';
import { DataTable, Empty, Json, PageHeader, Panel, useAsync } from '../ui';
import { Fragment, useState } from 'react';
import { api, fmtDate } from '../api';
import { PageProps } from '../nav';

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
    <Panel flush>
      {items.length === 0 && <Empty loading={log.loading}>No changes recorded yet.</Empty>}
      {items.length > 0 && <DataTable>
        {items.map((e) => (
          <Fragment key={e._id}>
            <Table.Tr className="clickable" onClick={() => setOpen(open === e._id ? null : e._id)}>
              <Table.Td w={190}><Text size="sm" c="dimmed">{fmtDate(e.date)}</Text></Table.Td>
              <Table.Td><b>{e.actor.name}</b> {e.action.replace(/-/g, ' ')} {e.kind} <span className="mono">{e.key}</span>
                {e.environment && <Text span c="dimmed"> in {e.environment.name}</Text>}
                {e.comment && <Text size="sm" c="dimmed">“{e.comment}”</Text>}</Table.Td>
            </Table.Tr>
            {open === e._id && <Table.Tr><Table.Td colSpan={2}><SimpleGrid cols={{ base: 1, sm: 2 }} className="page">
              <div><Text size="sm" c="dimmed">Before</Text><Json value={e.before} /></div>
              <div><Text size="sm" c="dimmed">After</Text><Json value={e.after} /></div>
            </SimpleGrid></Table.Td></Table.Tr>}
          </Fragment>
        ))}
      </DataTable>}
      {(before || items.length === 50) && <Group p="md">
        {before && <Button variant="default" onClick={() => setBefore(null)}>Newest</Button>}
        {items.length === 50 && <Button variant="default" onClick={() => setBefore(items[items.length - 1]._id)}>Older</Button>}
      </Group>}
    </Panel>
  );
}

export function AuditPage({ project }: PageProps) {
  return (
    <Stack gap="lg">
      <PageHeader title="Audit log" sub={`Every change in ${project.name}, newest first. Click an entry to see what changed.`} />
      <AuditList project={project.key} />
    </Stack>
  );
}
