import { CSSProperties, StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import '@mantine/core/styles.css';
import '@mantine/notifications/styles.css';
import './styles.css';
import { ActionIcon, Alert, AppShell, Avatar, Box, Burger, Button, Card, Group, Loader, MantineProvider, Menu, NavLink, PasswordInput, ScrollArea, Stack, Text, TextInput, Title, Tooltip, useComputedColorScheme, useMantineColorScheme } from '@mantine/core';
import { useDisclosure } from '@mantine/hooks';
import { Notifications } from '@mantine/notifications';
import { theme } from './theme';
import { api, Project } from './api';
import { Actions, CopyBox, Dot, Modal, useAsync, useToast } from './ui';
import { FlagsPage } from './pages/Flags';
import { FlagPage } from './pages/Flag';
import { EnvironmentsPage } from './pages/Environments';
import { AuditPage } from './pages/Audit';
import { AccountPage } from './pages/Account';
import { extraNav, extraRoutes } from './pages/registry';
import { ImportProject } from './pages/Import';
import { Brand, Icon } from './icons';

import { go, PageProps, User } from './nav';

function useHash() {
  const [hash, setHash] = useState(location.hash.slice(1) || '/');
  useEffect(() => {
    const h = () => setHash(location.hash.slice(1) || '/');
    window.addEventListener('hashchange', h);
    return () => window.removeEventListener('hashchange', h);
  }, []);
  return hash;
}

const Loading = () => <div className="auth"><Loader /></div>;

function AuthScreen({ setup, onDone, sso }: { setup: boolean; onDone: () => void; sso?: { enabled: boolean; only: boolean } }) {
  const ssoError = location.hash.startsWith('#/sso-error/') ? decodeURIComponent(location.hash.slice('#/sso-error/'.length)) : '';
  const [f, setF] = useState({ token: '', name: '', email: '', password: '' });
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true); setErr('');
    try {
      await api(setup ? '/auth/setup' : '/auth/login', { body: f });
      onDone();
    } catch (x: any) { setErr(x.message); } finally { setBusy(false); }
  };
  return (
    <div className="auth">
      <Card withBorder radius="lg" shadow="xl" padding="xl" w="min(420px, 100%)">
        <form onSubmit={submit}>
          <Stack>
            <Brand />
            <Title order={1}>{setup ? 'Set up your server' : 'Sign in'}</Title>
            {setup && <Text size="sm" c="dimmed">Enter the setup token you chose when you deployed (the ADMIN_BOOTSTRAP_TOKEN secret), then create the owner account.</Text>}
            {setup && <PasswordInput label="Setup token" value={f.token} onChange={(e) => setF({ ...f, token: e.target.value })} required />}
            {setup && <TextInput label="Your name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />}
            <TextInput label="Email" type="email" autoComplete="username" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} required />
            <PasswordInput label={setup ? 'Password (10 characters or more)' : 'Password'} autoComplete={setup ? 'new-password' : 'current-password'} value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} required />
            {err && <Alert color="red" variant="light">{err}</Alert>}
            <Button type="submit" size="md" loading={busy}>{setup ? 'Create owner account' : 'Sign in'}</Button>
            {!setup && sso?.enabled && <Button component="a" variant="default" href="/api/v2/auth/oidc/start">Sign in with single sign-on</Button>}
            {ssoError && <Alert color="red" variant="light">{ssoError}</Alert>}
          </Stack>
        </form>
      </Card>
    </div>
  );
}

function NewProject({ onClose, onCreated }: { onClose: () => void; onCreated: (key: string) => void }) {
  const [f, setF] = useState({ name: '', key: '' });
  const [keys, setKeys] = useState<Record<string, string> | null>(null);
  const [created, setCreated] = useState('');
  const toast = useToast();
  const autoKey = f.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const r = await api('/projects', { body: { name: f.name, key: f.key || autoKey } });
      setKeys(r.sdkKeys); setCreated(r.key);
    } catch (x: any) { toast(x.message, true); }
  };
  if (keys) return (
    <Modal key="keys" title="Project created" onClose={() => onCreated(created)}>
      <Stack>
        <Text>Copy the SDK keys now. They are shown only once; you can rotate a key later from Environments.</Text>
        {Object.entries(keys).map(([env, k]) => <Box key={env}><Text fw={600}>{env}</Text><CopyBox value={k} secret /></Box>)}
      </Stack>
      <Actions><Button onClick={() => onCreated(created)}>Done</Button></Actions>
    </Modal>
  );
  return (
    <Modal title="New project" onClose={onClose}>
      <form onSubmit={submit}>
        <Stack>
          <TextInput label="Name" data-autofocus value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required />
          <TextInput label="Key (used in the API)" value={f.key || autoKey} onChange={(e) => setF({ ...f, key: e.target.value })} required />
          <Text size="sm" c="dimmed">Creates Production and Test environments, each with its own keys.</Text>
        </Stack>
        <Actions><Button variant="default" onClick={onClose}>Cancel</Button><Button type="submit">Create project</Button></Actions>
      </form>
    </Modal>
  );
}

function SchemeToggle() {
  const { setColorScheme } = useMantineColorScheme();
  const dark = useComputedColorScheme('light') === 'dark';
  return (
    <Tooltip label={dark ? 'Light mode' : 'Dark mode'} withArrow>
      <ActionIcon variant="default" size="lg" aria-label={dark ? 'Switch to light mode' : 'Switch to dark mode'} onClick={() => setColorScheme(dark ? 'light' : 'dark')}>
        <Icon name={dark ? 'sun' : 'moon'} />
      </ActionIcon>
    </Tooltip>
  );
}

const menuProps = { shadow: 'lg', radius: 'md', width: 240, transitionProps: { transition: 'pop-top-left', duration: 160 } } as const;

function Shell({ user, onSignOut }: { user: User; onSignOut: () => void }) {
  const hash = useHash();
  const projects = useAsync(() => api<{ items: Project[] }>('/projects'), []);
  const [newProject, setNewProject] = useState(false);
  const [importing, setImporting] = useState(false);
  const [navOpen, nav] = useDisclosure(false);
  const parts = hash.split('/').filter(Boolean);
  const items = projects.data?.items ?? [];
  const project = items.find((p) => p.key === parts[1]) ?? items[0];
  const [envKey, setEnvKeyState] = useState('');
  useEffect(() => {
    if (!project) return;
    const saved = localStorage.getItem(`fw.env.${project.key}`);
    const valid = project.environments.find((e) => e.key === saved) ?? project.environments[0];
    setEnvKeyState(valid?.key ?? '');
  }, [project?.key, project?.environments.length]);
  useEffect(() => nav.close(), [hash]);
  const setEnvKey = (k: string) => { if (project) localStorage.setItem(`fw.env.${project.key}`, k); setEnvKeyState(k); };
  const created = (k: string) => { setNewProject(false); setImporting(false); projects.reload(); go(`/projects/${k}/flags`); };

  if (projects.loading && !projects.data) return <Loading />;
  if (!project) return (
    <div className="auth">
      <Card withBorder radius="lg" shadow="xl" padding="xl" w="min(420px, 100%)">
        <Stack>
          <Title order={1}>Welcome to LaunchLightly</Title>
          <Text c="dimmed">Create your first project. It comes with Production and Test environments.</Text>
          {user.role === 'admin' ? <Button onClick={() => setNewProject(true)}>New project</Button> : <Text>Ask an admin to create a project.</Text>}
        </Stack>
      </Card>
      {newProject && <NewProject onClose={() => setNewProject(false)} onCreated={created} />}
    </div>
  );
  if (parts[0] !== 'projects' && parts[0] !== 'account') { go(`/projects/${project.key}/flags`); return null; }

  const section = parts[0] === 'account' ? 'account' : parts[2] ?? 'flags';
  const props: PageProps = { project, envKey, setEnvKey, user, reloadProjects: projects.reload, params: parts.slice(3) };
  const env = project.environments.find((e) => e.key === envKey);
  const labels = new Map<string, string>([['flags', 'Flags'], ...extraNav, ['environments', 'Environments'], ['audit', 'Audit log']]);
  // Sidebar grouping. A section registered later but not listed here shows under "More".
  const groups: [string, string[]][] = [
    ['Release', ['flags', 'segments', 'releases', 'approvals']],
    ['Measure', ['insights', 'experiments']],
    ['Configure', ['environments', 'integrations']],
    ['Organisation', ['team', 'access', 'audit']],
  ];
  const ungrouped = [...labels.keys()].filter((k) => !groups.some(([, keys]) => keys.includes(k)));
  if (ungrouped.length) groups.push(['More', ungrouped]);
  const Extra = extraRoutes[section];
  const who = user.name || user.email;

  return (
    <AppShell header={{ height: 62 }} navbar={{ width: 240, breakpoint: 'sm', collapsed: { mobile: !navOpen } }} padding="lg" transitionDuration={260}>
      <AppShell.Header className="shell-header" style={{ '--env': env?.color } as CSSProperties}>
        <Group h="100%" px="md" justify="space-between" wrap="nowrap">
          <Group gap="sm" wrap="nowrap">
            <Burger opened={navOpen} onClick={nav.toggle} hiddenFrom="sm" size="sm" aria-label="Toggle navigation" />
            <Menu {...menuProps}>
              <Menu.Target><Button variant="default" data-testid="project-menu" rightSection="▾">{project.name}</Button></Menu.Target>
              <Menu.Dropdown>
                <Menu.Label>Projects</Menu.Label>
                {items.map((p) => <Menu.Item key={p.key} onClick={() => go(`/projects/${p.key}/flags`)} rightSection={p.key === project.key ? '✓' : null}>{p.name}</Menu.Item>)}
                {user.role === 'admin' && <><Menu.Divider />
                  <Menu.Item onClick={() => setNewProject(true)}>New project…</Menu.Item>
                  <Menu.Item onClick={() => setImporting(true)}>Import from LaunchDarkly…</Menu.Item></>}
              </Menu.Dropdown>
            </Menu>
            <Text c="dimmed" fw={600} visibleFrom="md">/ {labels.get(section) ?? 'Account'}{section === 'flags' && parts[3] ? ` / ${parts[3]}` : ''}</Text>
          </Group>
          <Group gap="sm" wrap="nowrap">
            <Menu {...menuProps} position="bottom-end">
              <Menu.Target><Button variant="default" data-testid="env-menu" leftSection={<Dot color={env?.color} />} rightSection="▾">{env?.name}</Button></Menu.Target>
              <Menu.Dropdown>
                <Menu.Label>Environments</Menu.Label>
                {project.environments.map((e) => <Menu.Item key={e.key} leftSection={<Dot color={e.color} />} rightSection={e.key === envKey ? '✓' : null} onClick={() => setEnvKey(e.key)}>{e.name}</Menu.Item>)}
              </Menu.Dropdown>
            </Menu>
            <SchemeToggle />
          </Group>
        </Group>
      </AppShell.Header>
      <AppShell.Navbar p="sm" className="shell-nav">
        <AppShell.Section p="xs"><Brand /></AppShell.Section>
        <AppShell.Section grow component={ScrollArea}>
          {groups.map(([title, keys]) => (
            <Box key={title} mt="md">
              <Text size="xs" fw={700} c="dimmed" tt="uppercase" px="sm" mb={4} style={{ letterSpacing: '.08em' }}>{title}</Text>
              {keys.filter((k) => labels.has(k)).map((k) => <NavLink key={k} href={`#/projects/${project.key}/${k}`} active={section === k} label={labels.get(k)} leftSection={<Icon name={k} />} />)}
            </Box>
          ))}
        </AppShell.Section>
        <AppShell.Section pt="sm" style={{ borderTop: '1px solid var(--mantine-color-default-border)' }}>
          <Menu {...menuProps} position="top-start">
            <Menu.Target>
              <NavLink component="button" label={who} description={user.role} leftSection={<Avatar name={who} color="brand" radius="xl" size={32} />} />
            </Menu.Target>
            <Menu.Dropdown>
              <Menu.Item component="a" href="#/account">Your account</Menu.Item>
              <Menu.Item color="red" onClick={async () => { await api('/auth/logout', { body: {} }); onSignOut(); }}>Sign out</Menu.Item>
            </Menu.Dropdown>
          </Menu>
        </AppShell.Section>
      </AppShell.Navbar>
      <AppShell.Main>
        <Box className="page" key={`${project.key}/${section}/${parts[3] ?? ''}`} maw={1200} mx="auto" pb={90}>
          {section === 'flags' && (parts[3] ? <FlagPage {...props} /> : <FlagsPage {...props} />)}
          {section === 'environments' && <EnvironmentsPage {...props} />}
          {section === 'audit' && <AuditPage {...props} />}
          {section === 'account' && <AccountPage {...props} />}
          {Extra && <Extra {...props} />}
        </Box>
      </AppShell.Main>
      {newProject && <NewProject onClose={() => setNewProject(false)} onCreated={created} />}
      {importing && <ImportProject onClose={() => setImporting(false)} onDone={created} />}
    </AppShell>
  );
}

function App() {
  const state = useAsync(() => api<{ setupRequired: boolean; user: User | null; sso?: { enabled: boolean; only: boolean } }>('/auth/state'), []);
  if (!state.data) return state.error ? <div className="auth"><Text>{state.error}</Text></div> : <Loading />;
  if (!state.data.user) return <AuthScreen setup={state.data.setupRequired} onDone={state.reload} sso={state.data.sso} />;
  return <Shell user={state.data.user} onSignOut={state.reload} />;
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <MantineProvider theme={theme} defaultColorScheme="auto">
      <Notifications position="top-right" />
      <App />
    </MantineProvider>
  </StrictMode>,
);
