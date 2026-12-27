import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';
import { api, Project } from './api';
import { Modal, ToastProvider, useAsync, useToast, CopyBox } from './ui';
import { FlagsPage } from './pages/Flags';
import { FlagPage } from './pages/Flag';
import { EnvironmentsPage } from './pages/Environments';
import { AuditPage } from './pages/Audit';
import { AccountPage } from './pages/Account';
import { extraNav, extraRoutes } from './pages/registry';
import { ImportProject } from './pages/Import';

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
    <div className="center-page">
      <form className="card auth-card stack" onSubmit={submit}>
        <div className="brand"><span className="brand-mark">F</span>Flagwire</div>
        <h1>{setup ? 'Set up your server' : 'Sign in'}</h1>
        {setup && <p className="muted small">Enter the setup token you chose when you deployed (the ADMIN_BOOTSTRAP_TOKEN secret), then create the owner account.</p>}
        {setup && <label className="field"><span>Setup token</span><input type="password" value={f.token} onChange={(e) => setF({ ...f, token: e.target.value })} required /></label>}
        {setup && <label className="field"><span>Your name</span><input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>}
        <label className="field"><span>Email</span><input type="email" autoComplete="username" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} required /></label>
        <label className="field"><span>Password{setup && ' (10 characters or more)'}</span><input type="password" autoComplete={setup ? 'new-password' : 'current-password'} value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} required /></label>
        {err && <div className="danger-text small">{err}</div>}
        <button className="primary" disabled={busy}>{setup ? 'Create owner account' : 'Sign in'}</button>
        {!setup && sso?.enabled && <a className="button" style={{ textAlign: 'center' }} href="/api/v2/auth/oidc/start">Sign in with single sign-on</a>}
        {ssoError && <div className="danger-text small">{ssoError}</div>}
      </form>
    </div>
  );
}

function NewProject({ onClose, onCreated }: { onClose: () => void; onCreated: (key: string) => void }) {
  const [f, setF] = useState({ name: '', key: '' });
  const [keys, setKeys] = useState<Record<string, string> | null>(null);
  const [created, setCreated] = useState('');
  const toast = useToast();
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const r = await api('/projects', { body: f });
      setKeys(r.sdkKeys); setCreated(r.key);
    } catch (x: any) { toast(x.message, true); }
  };
  if (keys) return (
    <Modal title="Project created" onClose={() => onCreated(created)}>
      <p>Copy the SDK keys now. They are shown only once; you can rotate a key later from Environments.</p>
      {Object.entries(keys).map(([env, k]) => <div key={env} className="stack" style={{ marginBottom: 10 }}><b>{env}</b><CopyBox value={k} secret /></div>)}
      <div className="modal-actions"><button className="primary" onClick={() => onCreated(created)}>Done</button></div>
    </Modal>
  );
  return (
    <Modal title="New project" onClose={onClose}>
      <form className="stack" onSubmit={submit}>
        <label className="field"><span>Name</span><input autoFocus value={f.name} onChange={(e) => setF({ name: e.target.value, key: f.key || '' })} required /></label>
        <label className="field"><span>Key (used in the API)</span>
          <input value={f.key || f.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')} onChange={(e) => setF({ ...f, key: e.target.value })} required /></label>
        <p className="muted small">Creates Production and Test environments, each with its own keys.</p>
        <div className="modal-actions"><button type="button" onClick={onClose}>Cancel</button><button className="primary">Create project</button></div>
      </form>
    </Modal>
  );
}

function Shell({ user, onSignOut }: { user: User; onSignOut: () => void }) {
  const hash = useHash();
  const projects = useAsync(() => api<{ items: Project[] }>('/projects'), []);
  const [newProject, setNewProject] = useState(false);
  const [importing, setImporting] = useState(false);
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
  const setEnvKey = (k: string) => { if (project) localStorage.setItem(`fw.env.${project.key}`, k); setEnvKeyState(k); };

  if (projects.loading && !projects.data) return <div className="center-page muted">Loading…</div>;
  if (!project) return (
    <div className="center-page">
      <div className="card auth-card stack">
        <h1>Welcome to Flagwire</h1>
        <p className="muted">Create your first project. It comes with Production and Test environments.</p>
        {user.role === 'admin' ? <button className="primary" onClick={() => setNewProject(true)}>New project</button> : <p>Ask an admin to create a project.</p>}
      </div>
      {newProject && <NewProject onClose={() => setNewProject(false)} onCreated={(k) => { setNewProject(false); projects.reload(); go(`/projects/${k}/flags`); }} />}
    </div>
  );
  if (parts[0] !== 'projects' && parts[0] !== 'account') { go(`/projects/${project.key}/flags`); return null; }

  const section = parts[0] === 'account' ? 'account' : parts[2] ?? 'flags';
  const props: PageProps = { project, envKey, setEnvKey, user, reloadProjects: projects.reload, params: parts.slice(3) };
  const env = project.environments.find((e) => e.key === envKey);
  const nav: [string, string][] = [['flags', 'Flags'], ...extraNav, ['environments', 'Environments'], ['audit', 'Audit log']];
  const Extra = extraRoutes[section];

  return (
    <div className="layout">
      <aside className="side">
        <div className="brand"><span className="brand-mark">F</span>Flagwire</div>
        <label className="field"><span>Project</span>
          <select value={project.key} onChange={(e) => e.target.value === '__new' ? setNewProject(true) : e.target.value === '__import' ? setImporting(true) : go(`/projects/${e.target.value}/flags`)}>
            {items.map((p) => <option key={p.key} value={p.key}>{p.name}</option>)}
            {user.role === 'admin' && <option value="__new">+ New project…</option>}
            {user.role === 'admin' && <option value="__import">+ Import from LaunchDarkly…</option>}
          </select>
        </label>
        <label className="field"><span>Environment</span>
          <div className="row">
            {env && <span className="dot" style={{ background: env.color }} />}
            <select className="grow" value={envKey} onChange={(e) => setEnvKey(e.target.value)}>
              {project.environments.map((e) => <option key={e.key} value={e.key}>{e.name}</option>)}
            </select>
          </div>
        </label>
        <nav className="nav">
          {nav.map(([k, label]) => <a key={k} href={`#/projects/${project.key}/${k}`} className={section === k ? 'active' : ''}>{label}</a>)}
        </nav>
        <div className="side-foot stack small">
          <a href="#/account" className={section === 'account' ? 'active' : ''}>{user.name || user.email}</a>
          <span className="muted">{user.role}</span>
          <button className="link" style={{ textAlign: 'left' }} onClick={async () => { await api('/auth/logout', { body: {} }); onSignOut(); }}>Sign out</button>
        </div>
      </aside>
      <main className="main">
        {section === 'flags' && (parts[3] ? <FlagPage {...props} /> : <FlagsPage {...props} />)}
        {section === 'environments' && <EnvironmentsPage {...props} />}
        {section === 'audit' && <AuditPage {...props} />}
        {section === 'account' && <AccountPage {...props} />}
        {Extra && <Extra {...props} />}
      </main>
      {newProject && <NewProject onClose={() => setNewProject(false)} onCreated={(k) => { setNewProject(false); projects.reload(); go(`/projects/${k}/flags`); }} />}
      {importing && <ImportProject onClose={() => setImporting(false)} onDone={(k) => { setImporting(false); projects.reload(); go(`/projects/${k}/flags`); }} />}
    </div>
  );
}

function App() {
  const state = useAsync(() => api<{ setupRequired: boolean; user: User | null; sso?: { enabled: boolean; only: boolean } }>('/auth/state'), []);
  if (!state.data) return <div className="center-page muted">{state.error ?? 'Loading…'}</div>;
  if (!state.data.user) return <AuthScreen setup={state.data.setupRequired} onDone={state.reload} sso={state.data.sso} />;
  return <Shell user={state.data.user} onSignOut={state.reload} />;
}

createRoot(document.getElementById('root')!).render(<StrictMode><ToastProvider><App /></ToastProvider></StrictMode>);
