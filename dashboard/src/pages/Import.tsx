import { useState } from 'react';
import { api } from '../api';
import { CopyBox, Modal, useToast } from '../ui';

export function ImportProject({ onClose, onDone }: { onClose: () => void; onDone: (key: string) => void }) {
  const toast = useToast();
  const [f, setF] = useState({ accessToken: '', projectKey: '', newProjectKey: '' });
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<any>(null);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try { setResult(await api('/import/launchdarkly', { body: { ...f, newProjectKey: f.newProjectKey || undefined } })); }
    catch (x: any) { toast(x.message, true); } finally { setBusy(false); }
  };
  if (result) return (
    <Modal title="Import finished" onClose={() => onDone(result.project.key)} wide>
      <p>Imported {result.flags} flags and {result.segments} segments into <b>{result.project.name}</b>. Copy the new SDK keys now; they are shown once.</p>
      {Object.entries<string>(result.sdkKeys).map(([env, k]) => <div key={env} className="stack" style={{ marginBottom: 8 }}><b>{env}</b><CopyBox value={k} secret /></div>)}
      {result.warnings.length > 0 && <><h3>Skipped</h3><ul className="small">{result.warnings.map((w: string) => <li key={w}>{w}</li>)}</ul></>}
      <div className="modal-actions"><button className="primary" onClick={() => onDone(result.project.key)}>Open project</button></div>
    </Modal>
  );
  return (
    <Modal title="Import a project from LaunchDarkly" onClose={onClose}>
      <form className="stack" onSubmit={submit}>
        <p className="muted small">Reads the project's environments, flags and segments through LaunchDarkly's REST API. Create a personal access token there with reader access. The token is used for this import only and is not stored.</p>
        <label className="field"><span>LaunchDarkly access token</span><input type="password" value={f.accessToken} onChange={(e) => setF({ ...f, accessToken: e.target.value })} required /></label>
        <label className="field"><span>Project key in LaunchDarkly</span><input className="mono" value={f.projectKey} onChange={(e) => setF({ ...f, projectKey: e.target.value })} required /></label>
        <label className="field"><span>Project key here (optional, defaults to the same)</span><input className="mono" value={f.newProjectKey} onChange={(e) => setF({ ...f, newProjectKey: e.target.value })} /></label>
        <p className="muted small">Each environment gets new keys here, so apps need the new SDK key as well as the new URL.</p>
        <div className="modal-actions"><button type="button" onClick={onClose}>Cancel</button><button className="primary" disabled={busy}>{busy ? 'Importing…' : 'Import'}</button></div>
      </form>
    </Modal>
  );
}
