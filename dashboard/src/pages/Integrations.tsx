import { Button, Group, SimpleGrid, Stack, Table, Text, Textarea, TextInput } from '@mantine/core';
import { Actions, CopyBox, DataTable, Dot, Empty, Modal, PageHeader, Panel, Pick, Pill, Switch, useAsync, useToast } from '../ui';
import { useState } from 'react';
import { ago, api } from '../api';
import { PageProps } from '../nav';

interface Webhook { _id: string; name?: string; url: string; secret?: string; statements?: any[]; on: boolean; tags: string[] }
interface Sub { _id: string; kind: string; name: string; config: Record<string, string>; statements: any[]; on: boolean; _status?: { successCount: number; errorCount: number; lastError?: string } }
interface Dest { _id: string; kind: string; name: string; config: Record<string, string>; on: boolean; version: number; _status: { sentCount: number; lastSentAt?: number; lastError?: string } }
interface Delivery { _id: number; status: string; attempts: number; responseCode: number | null; error: string | null; createdAt: number; title: string }

const SUB_KINDS: [string, string, string[]][] = [
  ['slack', 'Slack (incoming webhook)', ['url']], ['msteams', 'Microsoft Teams (workflow webhook)', ['url']],
  ['mattermost', 'Mattermost (incoming webhook)', ['url']], ['datadog', 'Datadog events', ['apiKey', 'hostURL']],
];
const DEST_KINDS: [string, string, string[]][] = [
  ['http', 'HTTP endpoint (raw events as JSON)', ['url', 'secret']], ['segment', 'Segment', ['writeKey', 'userIDContextKind', 'anonymousIDContextKind']],
  ['mparticle', 'mParticle', ['apiKey', 'secret', 'environment', 'userIdentities']], ['azure-event-hubs', 'Azure Event Hubs', ['namespace', 'name', 'policyName', 'policyKey']],
];
const policyFor = (project: string) => JSON.stringify([{ effect: 'allow', actions: ['*'], resources: [`proj/${project}:env/production:flag/*`] }], null, 2);

function Deliveries({ path, onClose }: { path: string; onClose: () => void }) {
  const list = useAsync(() => api<{ items: Delivery[] }>(path), [path]);
  return (
    <Modal title="Recent deliveries" onClose={onClose} wide>
      {(list.data?.items.length ?? 0) === 0 ? <Empty loading={list.loading}>Nothing sent yet.</Empty> : <DataTable min={420} head={['Change', 'Result', 'Tries']}>
        {list.data!.items.map((d) => <Table.Tr key={d._id}><Table.Td>{d.title}<Text size="xs" c="dimmed">{ago(d.createdAt)}</Text></Table.Td>
          <Table.Td><Pill on={d.status === 'ok'}>{d.status === 'ok' ? `Sent (${d.responseCode})` : d.status === 'pending' ? 'Retrying' : 'Failed'}</Pill>
            {d.error && <Text size="xs" c="dimmed">{d.error}</Text>}</Table.Td><Table.Td>{d.attempts}</Table.Td></Table.Tr>)}</DataTable>}
    </Modal>
  );
}

function ConfigFields({ fields, value, onChange }: { fields: string[]; value: Record<string, string>; onChange: (v: Record<string, string>) => void }) {
  return <>{fields.map((f) => <TextInput key={f} label={<span className="mono">{f}</span>} value={value[f] ?? ''} onChange={(e) => onChange({ ...value, [f]: e.target.value })} />)}</>;
}

const Quiet = ({ onClick, children, color = 'brand' }: { onClick: () => void; children: React.ReactNode; color?: string }) =>
  <Button variant="subtle" color={color} size="compact-sm" onClick={onClick}>{children}</Button>;

export function IntegrationsPage({ project, envKey, user }: PageProps) {
  const toast = useToast();
  const admin = user.role === 'admin';
  const hooks = useAsync(() => (admin ? api<{ items: Webhook[] }>('/webhooks') : Promise.resolve({ items: [] })), [admin]);
  const subs = useAsync(async () => {
    if (!admin) return [] as Sub[];
    const all = await Promise.all(SUB_KINDS.map(([k]) => api<{ items: Sub[] }>(`/integrations/${k}`)));
    return all.flatMap((r) => r.items);
  }, [admin]);
  const dests = useAsync(() => (admin ? api<{ items: Dest[] }>(`/destinations/${project.key}/${envKey}`) : Promise.resolve({ items: [] })), [admin, project.key, envKey]);
  const [hookForm, setHookForm] = useState<{ id?: string; name: string; url: string; secret: string; policy: string } | null>(null);
  const [subForm, setSubForm] = useState<{ kind: string; name: string; config: Record<string, string>; policy: string } | null>(null);
  const [destForm, setDestForm] = useState<{ kind: string; name: string; config: Record<string, string> } | null>(null);
  const [deliveries, setDeliveries] = useState<string | null>(null);
  const env = project.environments.find((e) => e.key === envKey);
  const run = async (fn: () => Promise<any>, ok: string, after: () => void) => { try { await fn(); toast(ok); after(); } catch (x: any) { toast(x.message, true); } };
  const parsePolicy = (text: string) => { const t = text.trim(); return t ? JSON.parse(t) : []; };
  if (!admin) return <Stack gap="lg"><PageHeader title="Integrations" /><Panel flush><Empty>Only admins can manage webhooks, notifications and data export.</Empty></Panel></Stack>;

  return (
    <Stack gap="lg">
      <PageHeader title="Integrations" sub="Tell other tools when something changes, and send SDK events where your team analyses them." />

      <Panel flush title="Webhooks" sub="LaunchDarkly's webhook format, signed with X-LD-Signature. Failed deliveries are retried."
        action={<Button onClick={() => setHookForm({ name: '', url: '', secret: '', policy: policyFor(project.key) })}>Add webhook</Button>}>
        {(hooks.data?.items.length ?? 0) === 0 ? <Empty loading={hooks.loading}>No webhooks.</Empty> : <DataTable head={['Webhook', 'Sends', 'On', '']}>
          {hooks.data!.items.map((w) => <Table.Tr key={w._id}>
            <Table.Td><b>{w.name || 'Webhook'}</b><Text size="xs" c="dimmed" className="mono">{w.url}</Text></Table.Td>
            <Table.Td className="mono">{w.statements?.map((s) => s.resources?.join(', ')).join('; ') || 'Every change'}</Table.Td>
            <Table.Td><Switch label="Webhook on" on={w.on} onChange={(v) => run(() => api(`/webhooks/${w._id}`, { method: 'PATCH', body: [{ op: 'replace', path: '/on', value: v }] }), v ? 'Webhook on' : 'Webhook off', hooks.reload)} /></Table.Td>
            <Table.Td><Group gap={4} wrap="nowrap"><Quiet onClick={() => setDeliveries(`/webhooks/${w._id}/deliveries`)}>Deliveries</Quiet>
              <Quiet onClick={() => setHookForm({ id: w._id, name: w.name ?? '', url: w.url, secret: w.secret ?? '', policy: JSON.stringify(w.statements ?? [], null, 2) })}>Edit</Quiet>
              <Quiet color="red" onClick={() => run(() => api(`/webhooks/${w._id}`, { method: 'DELETE' }), 'Webhook deleted', hooks.reload)}>Delete</Quiet></Group></Table.Td>
          </Table.Tr>)}</DataTable>}
      </Panel>

      <Panel flush title="Notifications" sub="A message in a chat or monitoring tool for each change that matches."
        action={<Button variant="default" onClick={() => setSubForm({ kind: 'slack', name: '', config: {}, policy: policyFor(project.key) })}>Add notification</Button>}>
        {(subs.data?.length ?? 0) === 0 ? <Empty loading={subs.loading}>No notifications.</Empty> : <DataTable head={['Name', 'Where', 'Sent', 'On', '']}>
          {subs.data!.map((s) => <Table.Tr key={s._id}>
            <Table.Td><b>{s.name}</b></Table.Td><Table.Td>{SUB_KINDS.find(([k]) => k === s.kind)?.[1]}</Table.Td>
            <Table.Td>{s._status?.successCount ?? 0} sent{s._status?.errorCount ? `, ${s._status.errorCount} failed` : ''}</Table.Td>
            <Table.Td><Switch label="Notification on" on={s.on} onChange={(v) => run(() => api(`/integrations/${s.kind}/${s._id}`, { method: 'PATCH', body: [{ op: 'replace', path: '/on', value: v }] }), v ? 'On' : 'Off', subs.reload)} /></Table.Td>
            <Table.Td><Group gap={4} wrap="nowrap"><Quiet onClick={() => setDeliveries(`/integrations/${s.kind}/${s._id}/deliveries`)}>Deliveries</Quiet>
              <Quiet color="red" onClick={() => run(() => api(`/integrations/${s.kind}/${s._id}`, { method: 'DELETE' }), 'Notification deleted', subs.reload)}>Delete</Quiet></Group></Table.Td>
          </Table.Tr>)}</DataTable>}
      </Panel>

      <Panel flush title="Data export" sub={<>SDK events from <Dot color={env?.color} /> {env?.name} (evaluations, custom events, identifies, page views and clicks) as they arrive.</>}
        action={<Button variant="default" onClick={() => setDestForm({ kind: 'http', name: '', config: {} })}>Add destination</Button>}>
        {(dests.data?.items.length ?? 0) === 0 ? <Empty loading={dests.loading}>No destinations in this environment.</Empty> : <DataTable head={['Destination', 'Sent', 'On', '']}>
          {dests.data!.items.map((d) => <Table.Tr key={d._id}>
            <Table.Td><b>{d.name || d.kind}</b><Text size="xs" c="dimmed">{DEST_KINDS.find(([k]) => k === d.kind)?.[1]}</Text></Table.Td>
            <Table.Td>{d._status.sentCount} events{d._status.lastSentAt ? `, last ${ago(d._status.lastSentAt)}` : ''}{d._status.lastError && <Text size="sm" c="red">{d._status.lastError}</Text>}</Table.Td>
            <Table.Td><Switch label="Destination on" on={d.on} onChange={(v) => run(() => api(`/destinations/${project.key}/${envKey}/${d._id}`, { method: 'PATCH', body: [{ op: 'replace', path: '/on', value: v }] }), v ? 'On' : 'Off', dests.reload)} /></Table.Td>
            <Table.Td><Quiet color="red" onClick={() => run(() => api(`/destinations/${project.key}/${envKey}/${d._id}`, { method: 'DELETE' }), 'Destination deleted', dests.reload)}>Delete</Quiet></Table.Td>
          </Table.Tr>)}</DataTable>}
      </Panel>

      {hookForm && <Modal title={hookForm.id ? 'Edit webhook' : 'Add webhook'} onClose={() => setHookForm(null)} wide>
        <Stack>
          <SimpleGrid cols={{ base: 1, sm: 2 }}>
            <TextInput label="Name" value={hookForm.name} onChange={(e) => setHookForm({ ...hookForm, name: e.target.value })} />
            <TextInput label="URL" value={hookForm.url} placeholder="https://" onChange={(e) => setHookForm({ ...hookForm, url: e.target.value })} />
          </SimpleGrid>
          <TextInput label="Signing secret (optional)" value={hookForm.secret} onChange={(e) => setHookForm({ ...hookForm, secret: e.target.value })} />
          <Textarea label="Which changes (policy statements; empty sends every change)" className="mono" rows={7} value={hookForm.policy} onChange={(e) => setHookForm({ ...hookForm, policy: e.target.value })} />
        </Stack>
        <Actions><Button variant="default" onClick={() => setHookForm(null)}>Cancel</Button><Button disabled={!hookForm.url} onClick={() => {
          let statements; try { statements = parsePolicy(hookForm.policy); } catch { toast('The policy is not valid JSON', true); return; }
          run(() => hookForm.id
            ? api(`/webhooks/${hookForm.id}`, { method: 'PATCH', body: [{ op: 'replace', path: '/name', value: hookForm.name }, { op: 'replace', path: '/url', value: hookForm.url },
                { op: 'replace', path: '/secret', value: hookForm.secret }, { op: 'replace', path: '/statements', value: statements }] })
            : api('/webhooks', { body: { name: hookForm.name, url: hookForm.url, secret: hookForm.secret || undefined, sign: !!hookForm.secret, on: true, statements } }),
          'Webhook saved', () => { setHookForm(null); hooks.reload(); });
        }}>Save webhook</Button></Actions>
      </Modal>}

      {subForm && <Modal title="Add notification" onClose={() => setSubForm(null)} wide>
        <Stack>
          <SimpleGrid cols={{ base: 1, sm: 2 }}>
            <Pick label="Send to" value={subForm.kind} data={SUB_KINDS.map(([value, label]) => ({ value, label }))} onChange={(kind) => setSubForm({ ...subForm, kind, config: {} })} />
            <TextInput label="Name" value={subForm.name} onChange={(e) => setSubForm({ ...subForm, name: e.target.value })} />
          </SimpleGrid>
          <ConfigFields fields={SUB_KINDS.find(([k]) => k === subForm.kind)![2]} value={subForm.config} onChange={(config) => setSubForm({ ...subForm, config })} />
          <Textarea label="Which changes (policy statements)" className="mono" rows={6} value={subForm.policy} onChange={(e) => setSubForm({ ...subForm, policy: e.target.value })} />
        </Stack>
        <Actions><Button variant="default" onClick={() => setSubForm(null)}>Cancel</Button><Button disabled={!subForm.name} onClick={() => {
          let statements; try { statements = parsePolicy(subForm.policy); } catch { toast('The policy is not valid JSON', true); return; }
          const config = Object.fromEntries(Object.entries(subForm.config).filter(([, v]) => v));
          run(() => api(`/integrations/${subForm.kind}`, { body: { name: subForm.name, config, statements, on: true } }), 'Notification added', () => { setSubForm(null); subs.reload(); });
        }}>Add notification</Button></Actions>
      </Modal>}

      {destForm && <Modal title={`Add destination in ${env?.name}`} onClose={() => setDestForm(null)} wide>
        <Stack>
          <SimpleGrid cols={{ base: 1, sm: 2 }}>
            <Pick label="Kind" value={destForm.kind} data={DEST_KINDS.map(([value, label]) => ({ value, label }))} onChange={(kind) => setDestForm({ ...destForm, kind, config: {} })} />
            <TextInput label="Name" value={destForm.name} onChange={(e) => setDestForm({ ...destForm, name: e.target.value })} />
          </SimpleGrid>
          <ConfigFields fields={DEST_KINDS.find(([k]) => k === destForm.kind)![2]} value={destForm.config} onChange={(config) => setDestForm({ ...destForm, config })} />
        </Stack>
        <Actions><Button variant="default" onClick={() => setDestForm(null)}>Cancel</Button><Button onClick={() => {
          const config = Object.fromEntries(Object.entries(destForm.config).filter(([, v]) => v));
          run(() => api(`/destinations/${project.key}/${envKey}`, { body: { kind: destForm.kind, name: destForm.name, config, on: true } }), 'Destination added', () => { setDestForm(null); dests.reload(); });
        }}>Add destination</Button></Actions>
      </Modal>}

      {deliveries && <Deliveries path={deliveries} onClose={() => setDeliveries(null)} />}
    </Stack>
  );
}

interface Trigger { _id: string; enabled: boolean; _integrationKey: string; instructions: { kind: string }[]; _triggerCount: number; _lastTriggeredAt?: number; triggerURL?: string }

/** The Triggers tab on a flag: secret URLs that turn the flag on or off. */
export function FlagTriggers({ project, flagKey, envKey, envName, canEdit }: { project: string; flagKey: string; envKey: string; envName: string; canEdit: boolean }) {
  const toast = useToast();
  const path = `/flags/${project}/${flagKey}/triggers/${envKey}`;
  const list = useAsync(() => api<{ items: Trigger[] }>(path), [path]);
  const [shown, setShown] = useState<string | null>(null);
  const act = async (fn: () => Promise<Trigger>, ok: string) => {
    try { const t = await fn(); if (t?.triggerURL) setShown(t.triggerURL); toast(ok); list.reload(); } catch (x: any) { toast(x.message, true); }
  };
  const patch = (id: string, kind: string, ok: string) => act(() => api(`${path}/${id}`, { method: 'PATCH', body: { instructions: [{ kind }] } }), ok);
  const add = (kind: string) => act(() => api(path, { body: { integrationKey: 'generic-trigger', instructions: [{ kind }] } }), 'Trigger added');
  return (
    <Stack className="rise">
      <Group justify="space-between"><Text c="dimmed">A trigger is a secret URL that turns this flag on or off in {envName} when a monitoring tool calls it.</Text>
        {canEdit && <Group gap="xs"><Button variant="default" onClick={() => add('turnFlagOff')}>Add "turn off" trigger</Button><Button variant="default" onClick={() => add('turnFlagOn')}>Add "turn on" trigger</Button></Group>}</Group>
      {shown && <Panel title="Copy this URL now. It is shown only once." sub={<>Call it with POST, for example: <span className="mono">curl -X POST &lt;url&gt;</span></>}><CopyBox value={shown} secret /></Panel>}
      <Panel flush>
        {(list.data?.items.length ?? 0) === 0 ? <Empty loading={list.loading}>No triggers in {envName}.</Empty> : <DataTable head={['Action', 'Calls', 'On', '']}>
          {list.data!.items.map((t) => <Table.Tr key={t._id}>
            <Table.Td>{t.instructions[0]?.kind === 'turnFlagOn' ? 'Turn the flag on' : 'Turn the flag off'}<Text size="xs" c="dimmed">{t._integrationKey}</Text></Table.Td>
            <Table.Td>{t._triggerCount}{t._lastTriggeredAt ? `, last ${ago(t._lastTriggeredAt)}` : ''}</Table.Td>
            <Table.Td><Switch label="Trigger on" on={t.enabled} disabled={!canEdit} onChange={(v) => patch(t._id, v ? 'enableTrigger' : 'disableTrigger', v ? 'Trigger on' : 'Trigger off')} /></Table.Td>
            <Table.Td>{canEdit && <Group gap={4} wrap="nowrap"><Quiet onClick={() => patch(t._id, 'cycleTriggerUrl', 'New URL made; the old one no longer works')}>New URL</Quiet>
              <Quiet color="red" onClick={() => act(() => api(`${path}/${t._id}`, { method: 'DELETE' }), 'Trigger deleted')}>Delete</Quiet></Group>}</Table.Td>
          </Table.Tr>)}</DataTable>}
      </Panel>
    </Stack>
  );
}
