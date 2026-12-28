import { Accordion, Avatar, Button, Code, Group, Stack, Table, Text, TextInput } from '@mantine/core';
import { Actions, CopyBox, DataTable, Modal, PageHeader, Panel, Pick, useAsync, useToast } from '../ui';
import { useState } from 'react';
import { ago, api, fmtDate } from '../api';
import { PageProps } from '../nav';

export function TeamPage({ user }: PageProps) {
  const toast = useToast();
  const members = useAsync(() => api<{ items: any[] }>('/members'), []);
  const tokens = useAsync(() => api<{ items: any[] }>('/tokens'), []);
  const [invite, setInvite] = useState(false);
  const [form, setForm] = useState({ email: '', name: '', role: 'writer' });
  const [secret, setSecret] = useState<{ title: string; value: string; note: string } | null>(null);
  const [tokenForm, setTokenForm] = useState({ name: '', role: user.role });
  const isAdmin = user.role === 'admin';
  const run = async (fn: () => Promise<unknown>, ok: string) => { try { await fn(); toast(ok); members.reload(); tokens.reload(); } catch (x: any) { toast(x.message, true); } };

  const roles = ['reader', 'writer', 'admin'];
  return (
    <Stack gap="lg">
      <PageHeader title="Team and API" sub="People who can sign in, and tokens for the REST API." />
      <Panel flush title="Members" sub="Admins manage everything. Writers change flags and segments. Readers only look." action={isAdmin && <Button onClick={() => setInvite(true)}>Add member</Button>}>
        <DataTable head={['Person', 'Role', 'Added', '']}>
          {(members.data?.items ?? []).map((m) => (
            <Table.Tr key={m._id}>
              <Table.Td><Group gap="sm" wrap="nowrap"><Avatar name={m.name || m.email} color="initials" radius="xl" /><div><Text fw={600} size="sm">{m.name}</Text><Text size="xs" c="dimmed">{m.email}</Text></div></Group></Table.Td>
              <Table.Td>{isAdmin && m._id !== user.id
                ? <Pick w={120} aria-label={`Role for ${m.email}`} value={m.role} data={roles} onChange={(role) => run(() => api(`/members/${m._id}`, { method: 'PATCH', body: { role } }), 'Role changed')} />
                : m.role}</Table.Td>
              <Table.Td><Text size="sm" c="dimmed">{fmtDate(m.creationDate)}</Text></Table.Td>
              <Table.Td>{isAdmin && m._id !== user.id && <Button variant="subtle" color="red" size="compact-sm" onClick={() => confirm(`Remove ${m.email}?`) && run(() => api(`/members/${m._id}`, { method: 'DELETE' }), 'Member removed')}>Remove</Button>}</Table.Td>
            </Table.Tr>
          ))}
        </DataTable>
      </Panel>

      <Panel title="API access tokens">
        <form onSubmit={async (e) => {
          e.preventDefault();
          try { const t = await api('/tokens', { body: tokenForm }); setSecret({ title: `Token “${t.name}”`, value: t.token, note: 'Send it as the Authorization header. It is shown only once.' }); setTokenForm({ name: '', role: user.role }); tokens.reload(); }
          catch (x: any) { toast(x.message, true); }
        }}>
          <Group>
            <TextInput w={260} aria-label="Token name" placeholder="Token name, e.g. CI pipeline" value={tokenForm.name} onChange={(e) => setTokenForm({ ...tokenForm, name: e.target.value })} required />
            <Pick w={120} aria-label="Token role" value={tokenForm.role} data={roles.filter((r) => roles.indexOf(r) <= roles.indexOf(user.role))} onChange={(role) => setTokenForm({ ...tokenForm, role: role as any })} />
            <Button type="submit">Create token</Button>
          </Group>
        </form>
        {(tokens.data?.items.length ?? 0) > 0 && <DataTable head={['Name', 'Role', 'Owner', 'Last used', '']}>
          {tokens.data!.items.map((t) => (
            <Table.Tr key={t._id}><Table.Td><b>{t.name}</b> <Text span size="xs" c="dimmed" className="mono">…{t.hint}</Text></Table.Td><Table.Td>{t.role}</Table.Td><Table.Td>{t.owner}</Table.Td>
              <Table.Td><Text size="sm" c="dimmed">{t.lastUsed ? ago(t.lastUsed) : 'never'}</Text></Table.Td>
              <Table.Td><Button variant="subtle" color="red" size="compact-sm" onClick={() => confirm(`Delete token ${t.name}?`) && run(() => api(`/tokens/${t._id}`, { method: 'DELETE' }), 'Token deleted')}>Delete</Button></Table.Td></Table.Tr>
          ))}</DataTable>}
        <Accordion variant="contained"><Accordion.Item value="rest"><Accordion.Control>Using the REST API</Accordion.Control><Accordion.Panel>
          <Code block>{`curl -H "Authorization: api-…" ${location.origin}/api/v2/flags/PROJECT

# Turn a flag on with a semantic patch
curl -X PATCH -H "Authorization: api-…" \\
  -H "Content-Type: application/json; domain-model=launchdarkly.semanticpatch" \\
  -d '{"environmentKey":"production","instructions":[{"kind":"turnFlagOn"}]}' \\
  ${location.origin}/api/v2/flags/PROJECT/FLAG`}</Code>
        </Accordion.Panel></Accordion.Item></Accordion>
      </Panel>

      {invite && (
        <Modal title="Add member" onClose={() => setInvite(false)}>
          <form onSubmit={async (e) => {
            e.preventDefault();
            try { const r = await api('/members', { body: form }); setInvite(false); setForm({ email: '', name: '', role: 'writer' }); members.reload();
              setSecret({ title: `Temporary password for ${r.email}`, value: r.temporaryPassword, note: 'Send it to them privately. They can change it under their account after signing in. No email is sent.' }); }
            catch (x: any) { toast(x.message, true); }
          }}>
            <Stack>
              <TextInput label="Email" type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} required data-autofocus />
              <TextInput label="Name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
              <Pick label="Role" value={form.role} data={['admin', 'writer', 'reader']} onChange={(role) => setForm({ ...form, role })} />
            </Stack>
            <Actions><Button variant="default" onClick={() => setInvite(false)}>Cancel</Button><Button type="submit">Add member</Button></Actions>
          </form>
        </Modal>
      )}
      {secret && (
        <Modal title={secret.title} onClose={() => setSecret(null)}>
          <Text mb="sm">{secret.note}</Text><CopyBox value={secret.value} secret />
          <Actions><Button onClick={() => setSecret(null)}>Done</Button></Actions>
        </Modal>
      )}
    </Stack>
  );
}
