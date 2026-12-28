import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/geist';
import '@fontsource-variable/geist-mono';
import './styles.css';
import { Alert, Box, Button, Card, Loader, PasswordInput, Segmented, Select, Stack, Text, TextInput, Title, Toasts } from './kit';
import { api, Project } from './api';
import { Actions, CopyBox, EnvSwitch, Modal, useAsync, useToast } from './ui';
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
      <Card>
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
            <Button type="submit" loading={busy}>{setup ? 'Create owner account' : 'Sign in'}</Button>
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

function useTheme() {
  const [theme, setTheme] = useState(() => document.documentElement.dataset.theme || 'dark');
  useEffect(() => { document.documentElement.dataset.theme = theme; try { localStorage.setItem('fw.theme', theme); } catch { /* not kept */ } }, [theme]);
  return [theme, () => setTheme(theme === 'dark' ? 'light' : 'dark')] as const;
}

/** ⌘K: jump to a page or a flag. */
function Search({ project, pages, onClose }: { project: string; pages: [string, string][]; onClose: () => void }) {
  const [q, setQ] = useState('');
  const flags = useAsync(() => api<{ items: { key: string; name: string }[] }>(`/flags/${project}`), [project]);
  const all = [
    ...pages.map(([k, label]) => ({ label, to: `/projects/${project}/${k}`, kind: 'Page' })),
    ...(flags.data?.items ?? []).map((f) => ({ label: f.name, to: `/projects/${project}/flags/${f.key}`, kind: f.key })),
  ];
  const found = all.filter((r) => `${r.label} ${r.kind}`.toLowerCase().includes(q.toLowerCase())).slice(0, 10);
  const open = (to: string) => { onClose(); go(to); };
  return (
    <Modal title="Search" onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); if (found[0]) open(found[0].to); }}>
        <TextInput data-autofocus aria-label="Search pages and flags" placeholder="Type a page or flag name" value={q} onChange={(e) => setQ(e.target.value)} />
      </form>
      <Box mt={8}>
        {found.map((r) => <button key={r.to} type="button" className="palette-item" onClick={() => open(r.to)}>{r.label}<Text span c="dimmed" size="xs" className="mono" style={{ marginLeft: 'auto' }}>{r.kind}</Text></button>)}
        {found.length === 0 && <Text c="dimmed" p="sm">Nothing matches.</Text>}
      </Box>
    </Modal>
  );
}

// Sections whose content depends on the chosen environment.
const BY_ENV = ['flags', 'segments', 'releases', 'approvals', 'insights', 'experiments', 'integrations'];

function Shell({ user, onSignOut }: { user: User; onSignOut: () => void }) {
  const hash = useHash();
  const projects = useAsync(() => api<{ items: Project[] }>('/projects'), []);
  const [newProject, setNewProject] = useState(false);
  const [importing, setImporting] = useState(false);
  const [navOpen, setNavOpen] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [searching, setSearching] = useState(false);
  const [theme, toggleTheme] = useTheme();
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
  useEffect(() => { setNavOpen(false); setSwitching(false); }, [hash]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setSearching(true); }
      if (e.key === 'Escape') setSwitching(false);
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);
  const setEnvKey = (k: string) => { if (project) localStorage.setItem(`fw.env.${project.key}`, k); setEnvKeyState(k); };
  const created = (k: string) => { setNewProject(false); setImporting(false); projects.reload(); go(`/projects/${k}/flags`); };

  if (projects.loading && !projects.data) return <Loading />;
  if (!project) return (
    <div className="auth">
      <Card>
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

  // Flag targeting has its own switch, which also shows each environment's on/off state.
  const envData = project.environments.map((e) => ({ value: e.key, label: e.name, dot: e.color }));
  const envSwitch = BY_ENV.includes(section) && !parts[3]
    ? <div data-testid="env-menu">{envData.length > 4
      ? <Select aria-label="Environment" data={envData} value={envKey} onChange={setEnvKey} />
      : <Segmented label="Environment" data={envData} value={envKey} onChange={setEnvKey} />}</div>
    : null;
  const pick = (fn: () => void) => () => { setSwitching(false); fn(); };

  return (
    <div className="stage">
      <div className="frame">
        <aside className="side" data-open={navOpen || undefined}>
          <Box px={6} pb={10}><Brand /></Box>
          <button type="button" className="search-field" onClick={() => setSearching(true)}><Icon name="search" /><span style={{ flex: 1 }}>Search…</span><span className="kbd">⌘</span><span className="kbd">K</span></button>
          <div className="switch-anchor" style={{ margin: '8px 0 2px' }}>
            <button type="button" className="search-field" data-testid="project-menu" aria-expanded={switching} onClick={() => setSwitching(!switching)}>
              <span className="kbd">{project.name.slice(0, 1).toUpperCase()}</span><span style={{ flex: 1, color: 'var(--fg)' }}>{project.name}</span>⇅
            </button>
            {switching && <div className="menu" role="menu">
              <div className="menu-label">Projects</div>
              {items.map((p) => <button key={p.key} type="button" role="menuitem" className="menu-item" onClick={pick(() => go(`/projects/${p.key}/flags`))}>{p.name}{p.key === project.key && <span style={{ marginLeft: 'auto' }}>✓</span>}</button>)}
              {user.role === 'admin' && <><div className="menu-sep" />
                <button type="button" role="menuitem" className="menu-item" onClick={pick(() => setNewProject(true))}>New project…</button>
                <button type="button" role="menuitem" className="menu-item" onClick={pick(() => setImporting(true))}>Import from LaunchDarkly…</button></>}
            </div>}
          </div>
          <nav className="side-scroll thin-scroll">
            {groups.map(([title, keys]) => (
              <Box key={title}>
                <div className="nav-label">{title}</div>
                {keys.filter((k) => labels.has(k)).map((k) => <a key={k} className="nav-item" href={`#/projects/${project.key}/${k}`} aria-current={section === k ? 'page' : undefined}><Icon name={k} />{labels.get(k)}</a>)}
              </Box>
            ))}
          </nav>
          <a className="nav-item" href="#/account" title={`${who} · ${user.role}`} aria-current={section === 'account' ? 'page' : undefined}><Icon name="account" />{who}</a>
          <button type="button" className="nav-item" onClick={toggleTheme}><Icon name={theme === 'dark' ? 'sun' : 'moon'} />{theme === 'dark' ? 'Light mode' : 'Dark mode'}</button>
          <button type="button" className="nav-item" onClick={async () => { await api('/auth/logout', { body: {} }); onSignOut(); }}><Icon name="signout" />Sign out</button>
        </aside>
        <div className="scrim-side" onClick={() => setNavOpen(false)} />
        <main className="pane thin-scroll">
          <button type="button" className="icon-btn menu-btn" aria-label="Open navigation" onClick={() => setNavOpen(true)}><Icon name="menu" /></button>
          <EnvSwitch.Provider value={envSwitch}>
            <div className="content" key={`${project.key}/${section}/${parts[3] ?? ''}`}>
              {section === 'flags' && (parts[3] ? <FlagPage {...props} /> : <FlagsPage {...props} />)}
              {section === 'environments' && <EnvironmentsPage {...props} />}
              {section === 'audit' && <AuditPage {...props} />}
              {section === 'account' && <AccountPage {...props} />}
              {Extra && <Extra {...props} />}
            </div>
          </EnvSwitch.Provider>
        </main>
      </div>
      {searching && <Search project={project.key} pages={[...labels]} onClose={() => setSearching(false)} />}
      {newProject && <NewProject onClose={() => setNewProject(false)} onCreated={created} />}
      {importing && <ImportProject onClose={() => setImporting(false)} onDone={created} />}
    </div>
  );
}

function App() {
  const state = useAsync(() => api<{ setupRequired: boolean; user: User | null; sso?: { enabled: boolean; only: boolean } }>('/auth/state'), []);
  if (!state.data) return state.error ? <div className="auth"><Text>{state.error}</Text></div> : <Loading />;
  if (!state.data.user) return <AuthScreen setup={state.data.setupRequired} onDone={state.reload} sso={state.data.sso} />;
  return <Shell user={state.data.user} onSignOut={state.reload} />;
}

try { document.documentElement.dataset.theme = localStorage.getItem('fw.theme') || 'dark'; } catch { document.documentElement.dataset.theme = 'dark'; }

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
    <Toasts />
  </StrictMode>,
);
