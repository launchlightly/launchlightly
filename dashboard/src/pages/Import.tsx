import { Button, List, PasswordInput, Stack, Text, TextInput, Title } from '../kit';
import { Actions, CopyBox, Modal, useToast } from '../ui';
import { useState } from 'react';
import { api } from '../api';

export function ImportProject({ onClose, onDone }: { onClose: () => void; onDone: (key: string) => void }) {
  const toast = useToast();
  const [f, setF] = useState({ accessToken: '', projectKey: '', newProjectKey: '', sdkKeys: '' });
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<any>(null);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try { setResult(await api('/import/launchdarkly', { body: {
      ...f, newProjectKey: f.newProjectKey || undefined,
      sdkKeys: Object.fromEntries(f.sdkKeys.split(/[\s,]+/).filter((x) => x.includes('=')).map((x) => x.split('=', 2))),
    } })); }
    catch (x: any) { toast(x.message, true); } finally { setBusy(false); }
  };
  if (result) return (
    <Modal key="done" title="Import finished" onClose={() => onDone(result.project.key)} wide>
      <Stack>
        <Text>Imported {result.flags} flags and {result.segments} segments into <b>{result.project.name}</b>. Copy the new SDK keys now; they are shown once.</Text>
        {Object.entries<string>(result.sdkKeys).map(([env, k]) => <div key={env}><Text fw={600}>{env}</Text><CopyBox value={k} secret /></div>)}
        {result.warnings.length > 0 && <><Title order={3}>Skipped</Title><List size="sm">{result.warnings.map((w: string) => <List.Item key={w}>{w}</List.Item>)}</List></>}
      </Stack>
      <Actions><Button onClick={() => onDone(result.project.key)}>Open project</Button></Actions>
    </Modal>
  );
  return (
    <Modal title="Import a project from LaunchDarkly" onClose={onClose}>
      <form onSubmit={submit}>
        <Stack>
          <Text size="sm" c="dimmed">Reads the project's environments, flags and segments through LaunchDarkly's REST API. Create a personal access token there with reader access. The token is used for this import only and is not stored.</Text>
          <PasswordInput label="LaunchDarkly access token" value={f.accessToken} onChange={(e) => setF({ ...f, accessToken: e.target.value })} required />
          <TextInput label="Project key in LaunchDarkly" className="mono" value={f.projectKey} onChange={(e) => setF({ ...f, projectKey: e.target.value })} required />
          <TextInput label="Project key here (optional, defaults to the same)" className="mono" value={f.newProjectKey} onChange={(e) => setF({ ...f, newProjectKey: e.target.value })} />
          <TextInput label="LaunchDarkly SDK keys (optional)" type="password" className="mono" placeholder="production=sdk-… test=sdk-…" value={f.sdkKeys} onChange={(e) => setF({ ...f, sdkKeys: e.target.value })} />
          <Text size="sm" c="dimmed">Needed only for segments with percentage rules, so the same contexts stay in them.</Text>
          <Text size="sm" c="dimmed">Each environment gets new keys here, so apps need the new SDK key as well as the new URL.</Text>
        </Stack>
        <Actions><Button variant="default" onClick={onClose}>Cancel</Button><Button type="submit" loading={busy}>Import</Button></Actions>
      </form>
    </Modal>
  );
}
