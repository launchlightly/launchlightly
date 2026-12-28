import { Accordion, Button, Code, ColorInput, Group, SegmentedControl, SimpleGrid, Stack, Text, TextInput } from '@mantine/core';
import { Actions, CopyBox, Dot, Modal, PageHeader, Panel, Pick, Switch, useToast } from '../ui';
import { useState } from 'react';
import { api, Environment } from '../api';
import { PageProps } from '../nav';

function Snippet({ env, origin }: { env: Environment; origin: string }) {
  const [lang, setLang] = useState('node');
  const code: Record<string, string> = {
    node: `import { init } from '@launchdarkly/node-server-sdk';\n\nconst client = init(process.env.SDK_KEY, {\n  baseUri: '${origin}',\n  streamUri: '${origin}',\n  eventsUri: '${origin}',\n});`,
    go: `config := ld.Config{\n  ServiceEndpoints: ldcomponents.RelayProxyEndpoints("${origin}"),\n}\nclient, _ := ld.MakeCustomClient(os.Getenv("SDK_KEY"), config, 5*time.Second)`,
    python: `import ldclient\nfrom ldclient.config import Config\n\nldclient.set_config(Config(os.environ["SDK_KEY"],\n  base_uri="${origin}", stream_uri="${origin}", events_uri="${origin}"))`,
    java: `LDConfig config = new LDConfig.Builder()\n  .serviceEndpoints(Components.serviceEndpoints().relayProxy("${origin}"))\n  .build();\nLDClient client = new LDClient(System.getenv("SDK_KEY"), config);`,
    dotnet: `var config = Configuration.Builder(sdkKey)\n  .ServiceEndpoints(Components.ServiceEndpoints().RelayProxy("${origin}"))\n  .Build();\nvar client = new LdClient(config);`,
    ruby: `config = LaunchDarkly::Config.new(\n  base_uri: "${origin}", stream_uri: "${origin}", events_uri: "${origin}")\nclient = LaunchDarkly::LDClient.new(ENV["SDK_KEY"], config)`,
    php: `$client = new LaunchDarkly\\LDClient(getenv('SDK_KEY'), [\n  'base_uri' => '${origin}',\n  'events_uri' => '${origin}',\n]);`,
    edge: `// Bind this deployment's FLAGS_KV namespace to your Worker as LD_KV\nimport { init } from '@launchdarkly/cloudflare-server-sdk';\n\nconst client = init('${env.clientSideId}', env.LD_KV);`,
    browser: `import { initialize } from 'launchdarkly-js-client-sdk';\n\nconst client = initialize('${env.clientSideId}', context, {\n  baseUrl: '${origin}',\n  streamUrl: '${origin}',\n  eventsUrl: '${origin}',\n});`,
  };
  return (
    <Stack gap="xs">
      <SegmentedControl value={lang} onChange={setLang} data={Object.keys(code)} transitionDuration={250} style={{ flexWrap: 'wrap' }} />
      <Code block>{code[lang]}</Code>
    </Stack>
  );
}

const Setting = ({ label, children }: { label: string; children: React.ReactNode }) => <Stack gap={6}><Text size="sm" fw={600}>{label}</Text>{children}</Stack>;

export function EnvironmentsPage({ project, user, reloadProjects }: PageProps) {
  const toast = useToast();
  const isAdmin = user.role === 'admin';
  const [revealed, setRevealed] = useState<{ env: string; key: string } | null>(null);
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState({ name: '', key: '', color: '#6366f1' });
  const [rotate, setRotate] = useState<Environment | null>(null);
  const [hours, setHours] = useState(0);
  const origin = location.origin;

  const call = async (fn: () => Promise<unknown>, ok?: string) => {
    try { await fn(); if (ok) toast(ok); reloadProjects(); } catch (x: any) { toast(x.message, true); }
  };
  const doRotate = async () => {
    if (!rotate) return;
    try {
      const r = await api(`/projects/${project.key}/environments/${rotate.key}/apiKey`, { body: { expireOldInHours: hours } });
      setRevealed({ env: rotate.name, key: r.apiKey }); setRotate(null); reloadProjects();
    } catch (x: any) { toast(x.message, true); }
  };
  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const key = form.key || form.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
      const r = await api(`/projects/${project.key}/environments`, { body: { ...form, key } });
      setCreating(false); setForm({ name: '', key: '', color: '#6366f1' });
      setRevealed({ env: r.name, key: r.apiKey }); reloadProjects();
    } catch (x: any) { toast(x.message, true); }
  };

  const patch = (key: string, body: unknown, ok: string) => call(() => api(`/projects/${project.key}/environments/${key}`, { method: 'PATCH', body }), ok);
  return (
    <Stack gap="lg">
      <PageHeader title="Environments" sub={`Keys and SDK setup for ${project.name}`} action={isAdmin && <Button onClick={() => setCreating(true)}>New environment</Button>} />
      <Stack className="rise">
        {project.environments.map((e) => (
          <Panel key={e.key} title={<Group gap="xs"><Dot color={e.color} />{e.name}<Text span size="sm" c="dimmed" className="mono">{e.key}</Text></Group>}
            action={isAdmin && <Group gap="xs" justify="flex-end">
              <Button size="xs" variant="default" onClick={() => { setHours(0); setRotate(e); }}>Rotate SDK key</Button>
              <Button size="xs" variant="default" onClick={() => call(() => api(`/projects/${project.key}/environments/${e.key}/mobileKey`, { body: {} }), 'Mobile key reset')}>Reset mobile key</Button>
              <Button size="xs" variant="light" color="red" onClick={() => confirm(`Delete ${e.name}? Its flag targeting and keys are removed.`) &&
                call(() => api(`/projects/${project.key}/environments/${e.key}`, { method: 'DELETE' }), 'Environment deleted')}>Delete</Button>
            </Group>}>
            <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="lg">
              <Setting label="SDK key (server-side, secret)"><Code p="xs">sdk-••••••••{e.sdkKeyHint}</Code><Text size="xs" c="dimmed">Shown once when created or rotated.</Text></Setting>
              <Setting label="Mobile key"><CopyBox value={e.mobileKey} /></Setting>
              <Setting label="Client-side ID (browser SDKs)"><CopyBox value={e.clientSideId} /></Setting>
              <Setting label="Secure mode (browser SDKs must send a hash)">
                <Group gap="xs"><Switch label="Secure mode" on={e.secureMode} disabled={!isAdmin} onChange={(v) => patch(e.key, { secureMode: v }, `Secure mode ${v ? 'on' : 'off'}`)} />
                  <Text size="sm" c="dimmed">{e.secureMode ? 'On' : 'Off'}</Text></Group></Setting>
              <Setting label="Flag changes need an approved request">
                <Group><Switch label="Require approvals" on={!!e.approvalSettings?.required} disabled={!isAdmin}
                  onChange={(v) => patch(e.key, { approvalSettings: { ...(e.approvalSettings ?? {}), required: v, minNumApprovals: e.approvalSettings?.minNumApprovals ?? 1 } }, `Approvals ${v ? 'required' : 'off'}`)} />
                  {e.approvalSettings?.required && <TextInput type="number" size="xs" w={90} min={1} max={10} aria-label="Approvals needed" value={e.approvalSettings.minNumApprovals} disabled={!isAdmin}
                    onChange={(x) => patch(e.key, { approvalSettings: { ...e.approvalSettings, minNumApprovals: Number(x.target.value) } }, 'Saved')} />}</Group></Setting>
              <Setting label="Every change needs a comment">
                <Switch label="Require comments" on={!!e.requireComments} disabled={!isAdmin} onChange={(v) => patch(e.key, { requireComments: v }, `Comments ${v ? 'required' : 'optional'}`)} /></Setting>
            </SimpleGrid>
            <Accordion variant="contained"><Accordion.Item value="sdk"><Accordion.Control>SDK setup snippets</Accordion.Control><Accordion.Panel><Snippet env={e} origin={origin} /></Accordion.Panel></Accordion.Item></Accordion>
          </Panel>
        ))}
      </Stack>
      {creating && (
        <Modal title="New environment" onClose={() => setCreating(false)}>
          <form onSubmit={create}>
            <Stack>
              <TextInput label="Name" data-autofocus value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required />
              <TextInput label="Key" value={form.key || form.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')} onChange={(e) => setForm({ ...form, key: e.target.value })} />
              <ColorInput label="Colour" value={form.color} onChange={(color) => setForm({ ...form, color })} />
            </Stack>
            <Actions><Button variant="default" onClick={() => setCreating(false)}>Cancel</Button><Button type="submit">Create</Button></Actions>
          </form>
        </Modal>
      )}
      {rotate && (
        <Modal title={`Rotate the ${rotate.name} SDK key`} onClose={() => setRotate(null)}>
          <Text mb="sm">Servers using the current key need the new one. Keep the old key working for a while so you can roll out the change.</Text>
          <Pick label="Old key keeps working for" value={String(hours)} onChange={(v) => setHours(Number(v))}
            data={[{ value: '0', label: 'Stop now' }, { value: '1', label: '1 hour' }, { value: '24', label: '1 day' }, { value: '168', label: '7 days' }]} />
          <Actions><Button variant="default" onClick={() => setRotate(null)}>Cancel</Button><Button onClick={doRotate}>Rotate key</Button></Actions>
        </Modal>
      )}
      {revealed && (
        <Modal title={`New SDK key for ${revealed.env}`} onClose={() => setRevealed(null)}>
          <Text mb="sm">Copy it now. It will not be shown again.</Text>
          <CopyBox value={revealed.key} secret />
          <Actions><Button onClick={() => setRevealed(null)}>Done</Button></Actions>
        </Modal>
      )}
    </Stack>
  );
}
