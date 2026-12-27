import { useState } from 'react';
import { api, Environment } from '../api';
import { PageProps } from '../nav';
import { CopyBox, Modal, Switch, useToast } from '../ui';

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
    <div className="stack">
      <div className="row wrap">{Object.keys(code).map((k) => <button key={k} className={k === lang ? 'primary' : ''} onClick={() => setLang(k)}>{k}</button>)}</div>
      <pre className="json">{code[lang]}</pre>
    </div>
  );
}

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

  return (
    <div className="stack">
      <div className="spread"><div><h1>Environments</h1><div className="muted">Keys and SDK setup for {project.name}</div></div>
        {isAdmin && <button className="primary" onClick={() => setCreating(true)}>New environment</button>}</div>
      {project.environments.map((e) => (
        <div className="card stack" key={e.key}>
          <div className="spread">
            <div className="row"><span className="dot" style={{ background: e.color }} /><h2 style={{ margin: 0 }}>{e.name}</h2><span className="mono muted">{e.key}</span></div>
            {isAdmin && <div className="row">
              <button onClick={() => { setHours(0); setRotate(e); }}>Rotate SDK key</button>
              <button onClick={() => call(() => api(`/projects/${project.key}/environments/${e.key}/mobileKey`, { body: {} }), 'Mobile key reset')}>Reset mobile key</button>
              <button className="danger" onClick={() => confirm(`Delete ${e.name}? Its flag targeting and keys are removed.`) &&
                call(() => api(`/projects/${project.key}/environments/${e.key}`, { method: 'DELETE' }), 'Environment deleted')}>Delete</button>
            </div>}
          </div>
          <div className="grid2">
            <div className="stack"><b className="small">SDK key (server-side, secret)</b><div className="keybox"><code>sdk-••••••••{e.sdkKeyHint}</code></div>
              <span className="muted small">Shown once when created or rotated.</span></div>
            <div className="stack"><b className="small">Mobile key</b><CopyBox value={e.mobileKey} /></div>
            <div className="stack"><b className="small">Client-side ID (browser SDKs)</b><CopyBox value={e.clientSideId} /></div>
            <div className="stack"><b className="small">Secure mode (browser SDKs must send a hash)</b>
              <div className="row"><Switch label="Secure mode" on={e.secureMode} disabled={!isAdmin}
                onChange={(v) => call(() => api(`/projects/${project.key}/environments/${e.key}`, { method: 'PATCH', body: { secureMode: v } }), `Secure mode ${v ? 'on' : 'off'}`)} />
                <span className="small muted">{e.secureMode ? 'On' : 'Off'}</span></div></div>
            <div className="stack"><b className="small">Flag changes need an approved request</b>
              <div className="row"><Switch label="Require approvals" on={!!e.approvalSettings?.required} disabled={!isAdmin}
                onChange={(v) => call(() => api(`/projects/${project.key}/environments/${e.key}`, { method: 'PATCH', body: { approvalSettings: { ...(e.approvalSettings ?? {}), required: v, minNumApprovals: e.approvalSettings?.minNumApprovals ?? 1 } } }), `Approvals ${v ? 'required' : 'off'}`)} />
                {e.approvalSettings?.required && <label className="row small">Approvals needed <input type="number" min={1} max={10} style={{ width: 60 }} value={e.approvalSettings.minNumApprovals} disabled={!isAdmin}
                  onChange={(x) => call(() => api(`/projects/${project.key}/environments/${e.key}`, { method: 'PATCH', body: { approvalSettings: { ...e.approvalSettings, minNumApprovals: Number(x.target.value) } } }), 'Saved')} /></label>}</div></div>
            <div className="stack"><b className="small">Every change needs a comment</b>
              <div className="row"><Switch label="Require comments" on={!!e.requireComments} disabled={!isAdmin}
                onChange={(v) => call(() => api(`/projects/${project.key}/environments/${e.key}`, { method: 'PATCH', body: { requireComments: v } }), `Comments ${v ? 'required' : 'optional'}`)} /></div></div>
          </div>
          <details><summary className="small">SDK setup snippets</summary><Snippet env={e} origin={origin} /></details>
        </div>
      ))}
      {creating && (
        <Modal title="New environment" onClose={() => setCreating(false)}>
          <form className="stack" onSubmit={create}>
            <label className="field"><span>Name</span><input autoFocus value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required /></label>
            <label className="field"><span>Key</span><input value={form.key || form.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')} onChange={(e) => setForm({ ...form, key: e.target.value })} /></label>
            <label className="field"><span>Colour</span><input type="color" value={form.color} onChange={(e) => setForm({ ...form, color: e.target.value })} /></label>
            <div className="modal-actions"><button type="button" onClick={() => setCreating(false)}>Cancel</button><button className="primary">Create</button></div>
          </form>
        </Modal>
      )}
      {rotate && (
        <Modal title={`Rotate the ${rotate.name} SDK key`} onClose={() => setRotate(null)}>
          <p>Servers using the current key need the new one. Keep the old key working for a while so you can roll out the change.</p>
          <label className="field"><span>Old key keeps working for</span>
            <select value={hours} onChange={(e) => setHours(Number(e.target.value))}>
              <option value={0}>Stop now</option><option value={1}>1 hour</option><option value={24}>1 day</option><option value={168}>7 days</option>
            </select></label>
          <div className="modal-actions"><button onClick={() => setRotate(null)}>Cancel</button><button className="primary" onClick={doRotate}>Rotate key</button></div>
        </Modal>
      )}
      {revealed && (
        <Modal title={`New SDK key for ${revealed.env}`} onClose={() => setRevealed(null)}>
          <p>Copy it now. It will not be shown again.</p>
          <CopyBox value={revealed.key} secret />
          <div className="modal-actions"><button className="primary" onClick={() => setRevealed(null)}>Done</button></div>
        </Modal>
      )}
    </div>
  );
}
