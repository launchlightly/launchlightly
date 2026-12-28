import { Button, Checkbox, Group, SimpleGrid, Spoiler, Stack, Table, Text, Textarea, TextInput } from '@mantine/core';
import { Actions, DataTable, Dot, Empty, Json, Modal, PageHeader, Panel, Pill, useAsync, useToast } from '../ui';
import { useState } from 'react';
import { ago, api } from '../api';
import { PageProps } from '../nav';

interface Role { key: string; name: string; description: string; policy: any[]; basePermissions: string }
interface Team { key: string; name: string; description: string; roles: { items: { key: string }[] }; members: { totalCount: number } }
interface Member { _id: string; email: string; name: string; role: string; customRoles: string[] }

const EXAMPLE = JSON.stringify([{ effect: 'allow', actions: ['updateOn'], resources: ['proj/*:env/production:flag/*'] }], null, 2);

function RoleEditor({ role, onClose, onSaved }: { role: Role | null; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const [name, setName] = useState(role?.name ?? '');
  const [description, setDescription] = useState(role?.description ?? '');
  const [policy, setPolicy] = useState(role ? JSON.stringify(role.policy, null, 2) : EXAMPLE);
  const save = async () => {
    let parsed;
    try { parsed = JSON.parse(policy); } catch { toast('The policy is not valid JSON', true); return; }
    try {
      if (role) await api(`/roles/${role.key}`, { method: 'PATCH', body: { name, description, policy: parsed } });
      else await api('/roles', { body: { key: name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''), name, description, policy: parsed } });
      toast('Role saved'); onSaved();
    } catch (x: any) { toast(x.message, true); }
  };
  return (
    <Modal title={role ? `Role: ${role.name}` : 'New custom role'} onClose={onClose} wide>
      <Stack>
        <SimpleGrid cols={{ base: 1, sm: 2 }}>
          <TextInput label="Name" value={name} onChange={(e) => setName(e.target.value)} data-autofocus />
          <TextInput label="Description" value={description} onChange={(e) => setDescription(e.target.value)} />
        </SimpleGrid>
        <Textarea label="Policy (LaunchDarkly's policy language: effect, actions, resources)" className="mono" rows={12} value={policy} onChange={(e) => setPolicy(e.target.value)} />
        <Text size="sm" c="dimmed">Resources look like <span className="mono">proj/shop:env/production:flag/*</span>; add <span className="mono">;tag</span> to match tags. Actions include updateOn, updateRules, updateTargets, updateFallthrough, createFlag, deleteFlag, reviewApprovalRequest and applyApprovalRequest. A deny always wins.</Text>
      </Stack>
      <Actions><Button variant="default" onClick={onClose}>Cancel</Button><Button disabled={!name} onClick={save}>Save role</Button></Actions>
    </Modal>
  );
}

export function AccessPage({ user }: PageProps) {
  const toast = useToast();
  const roles = useAsync(() => api<{ items: Role[] }>('/roles'), []);
  const teams = useAsync(() => api<{ items: Team[] }>('/teams'), []);
  const members = useAsync(() => api<{ items: Member[] }>('/members'), []);
  const [editing, setEditing] = useState<Role | null | 'new'>(null);
  const [teamForm, setTeamForm] = useState<{ name: string } | null>(null);
  const admin = user.role === 'admin';
  const run = async (fn: () => Promise<any>, ok: string, reload: () => void) => { try { await fn(); toast(ok); reload(); } catch (x: any) { toast(x.message, true); } };
  return (
    <Stack gap="lg">
      <PageHeader title="Roles and teams" sub="Custom roles give people exactly the access they need, alone or through a team." />
      <Panel flush title="Custom roles" action={admin && <Button onClick={() => setEditing('new')}>New role</Button>}>
        {(roles.data?.items.length ?? 0) === 0 ? <Empty loading={roles.loading}>No custom roles yet.</Empty> : <DataTable head={['Role', 'Statements', '']}>
          {roles.data!.items.map((r) => <Table.Tr key={r.key} className="clickable" onClick={() => admin && setEditing(r)}>
            <Table.Td><b>{r.name}</b><Text size="xs" c="dimmed" className="mono">{r.key}</Text><Text size="sm" c="dimmed">{r.description}</Text></Table.Td>
            <Table.Td>{r.policy.length}</Table.Td>
            <Table.Td>{admin && <Button variant="subtle" color="red" size="compact-sm" onClick={(e) => { e.stopPropagation(); run(() => api(`/roles/${r.key}`, { method: 'DELETE' }), 'Role deleted', roles.reload); }}>Delete</Button>}</Table.Td>
          </Table.Tr>)}</DataTable>}
      </Panel>
      <Panel flush title="Teams" action={admin && <Button variant="default" onClick={() => setTeamForm({ name: '' })}>New team</Button>}>
        {(teams.data?.items.length ?? 0) === 0 ? <Empty loading={teams.loading}>No teams yet.</Empty> : <DataTable head={['Team', 'Members', 'Roles']}>
          {teams.data!.items.map((t) => <Table.Tr key={t.key}><Table.Td><b>{t.name}</b><Text size="xs" c="dimmed" className="mono">{t.key}</Text></Table.Td><Table.Td>{t.members.totalCount}</Table.Td>
            <Table.Td><Group>{(roles.data?.items ?? []).map((r) => {
              const has = t.roles.items.some((x) => x.key === r.key);
              return <Checkbox key={r.key} label={r.name} disabled={!admin} checked={has}
                onChange={() => run(() => api(`/teams/${t.key}`, { method: 'PATCH', body: { instructions: [{ kind: has ? 'removeCustomRoles' : 'addCustomRoles', values: [r.key] }] } }), 'Team updated', teams.reload)} />;
            })}</Group></Table.Td></Table.Tr>)}</DataTable>}
      </Panel>
      <Panel flush title="Members' roles">
        <DataTable head={['Member', 'Built-in role', 'Custom roles', 'Teams']}>
          {(members.data?.items ?? []).map((m) => <Table.Tr key={m._id}><Table.Td>{m.name}<Text size="xs" c="dimmed">{m.email}</Text></Table.Td><Table.Td>{m.role}</Table.Td>
            <Table.Td><Group>{(roles.data?.items ?? []).map((r) => {
              const has = m.customRoles.includes(r.key);
              return <Checkbox key={r.key} label={r.name} disabled={!admin} checked={has}
                onChange={() => run(() => api(`/members/${m._id}`, { method: 'PATCH', body: [{ op: 'replace', path: '/customRoles', value: has ? m.customRoles.filter((k) => k !== r.key) : [...m.customRoles, r.key] }] }), 'Roles updated', members.reload)} />;
            })}</Group></Table.Td>
            <Table.Td><Group gap={4}>{(teams.data?.items ?? []).map((t) => <Button key={t.key} variant="subtle" size="compact-sm" disabled={!admin}
              onClick={() => run(() => api(`/teams/${t.key}`, { method: 'PATCH', body: { instructions: [{ kind: 'addMembers', values: [m._id] }] } }), `Added to ${t.name}`, teams.reload)}>+ {t.name}</Button>)}</Group></Table.Td>
          </Table.Tr>)}
        </DataTable>
      </Panel>
      {editing && <RoleEditor role={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); roles.reload(); }} />}
      {teamForm && <Modal title="New team" onClose={() => setTeamForm(null)}>
        <TextInput label="Name" data-autofocus value={teamForm.name} onChange={(e) => setTeamForm({ name: e.target.value })} />
        <Actions><Button variant="default" onClick={() => setTeamForm(null)}>Cancel</Button><Button disabled={!teamForm.name}
          onClick={() => run(() => api('/teams', { body: { key: teamForm.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''), name: teamForm.name } }), 'Team created', () => { setTeamForm(null); teams.reload(); })}>Create team</Button></Actions>
      </Modal>}
    </Stack>
  );
}

interface Approval { _id: string; flagKey: string; description: string; requestorName: string; reviewStatus: string; status: string; creationDate: number; allReviews: { kind: string; memberName: string; comment: string }[]; instructions: any[]; config?: any }

export function ApprovalsPage({ project, envKey, user }: PageProps) {
  const toast = useToast();
  const list = useAsync(() => api<{ items: Approval[] }>(`/projects/${project.key}/environments/${envKey}/approval-requests`), [project.key, envKey]);
  const env = project.environments.find((e) => e.key === envKey);
  const act = async (a: Approval, path: string, payload: any, ok: string) => {
    try { await api(`/projects/${project.key}/flags/${a.flagKey}/environments/${envKey}/approval-requests/${a._id}${path}`, { body: payload }); toast(ok); list.reload(); }
    catch (x: any) { toast(x.message, true); }
  };
  return (
    <Stack gap="lg">
      <PageHeader title="Approvals" sub={<>Change requests in <Dot color={env?.color} /> {env?.name}{env?.approvalSettings?.required ? `, which needs ${env.approvalSettings.minNumApprovals} approval${env.approvalSettings.minNumApprovals > 1 ? 's' : ''} per change` : ''}.</>} />
      <Panel flush>
        {(list.data?.items.length ?? 0) === 0 ? <Empty loading={list.loading}>No change requests in this environment.</Empty> : <DataTable head={['Change', 'Status', 'Reviews', '']}>
          {list.data!.items.map((a) => <Table.Tr key={a._id}>
            <Table.Td><b className="mono">{a.flagKey}</b><Text size="sm">{a.description}</Text><Text size="xs" c="dimmed">{a.requestorName}, {ago(a.creationDate)}</Text>
              <Spoiler maxHeight={0} showLabel="What changes" hideLabel="Hide"><Json value={a.instructions.length ? a.instructions : a.config} /></Spoiler></Table.Td>
            <Table.Td><Pill on={a.reviewStatus === 'approved'}>{a.status === 'completed' ? 'Applied' : a.status === 'failed' ? 'Failed' : a.reviewStatus}</Pill></Table.Td>
            <Table.Td>{a.allReviews.map((r, i) => <Text size="sm" key={i}>{r.memberName}: {r.kind}{r.comment ? `, "${r.comment}"` : ''}</Text>)}</Table.Td>
            <Table.Td>{a.status === 'pending' && user.role !== 'reader' && <Group gap="xs">
              <Button size="xs" variant="light" color="teal" onClick={() => act(a, '/reviews', { kind: 'approve' }, 'Approved')}>Approve</Button>
              <Button size="xs" variant="light" color="red" onClick={() => act(a, '/reviews', { kind: 'decline' }, 'Declined')}>Decline</Button>
              {a.reviewStatus === 'approved' && <Button size="xs" onClick={() => act(a, '/apply', {}, 'Applied. Connected SDKs have the change.')}>Apply</Button>}
            </Group>}</Table.Td>
          </Table.Tr>)}</DataTable>}
      </Panel>
    </Stack>
  );
}
