import { useState } from 'react';
import { api } from '../api';
import { PageProps } from '../nav';
import { useToast } from '../ui';

export function AccountPage({ user }: PageProps) {
  const toast = useToast();
  const [f, setF] = useState({ current: '', next: '' });
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    try { await api('/auth/password', { body: f }); setF({ current: '', next: '' }); toast('Password changed. Other sessions were signed out.'); }
    catch (x: any) { toast(x.message, true); }
  };
  return (
    <div className="stack">
      <div><h1>Your account</h1><div className="muted">{user.email} · {user.role}</div></div>
      <form className="card stack" onSubmit={submit} style={{ maxWidth: 420 }}>
        <h2>Change password</h2>
        <label className="field"><span>Current password</span><input type="password" autoComplete="current-password" value={f.current} onChange={(e) => setF({ ...f, current: e.target.value })} required /></label>
        <label className="field"><span>New password (10 characters or more)</span><input type="password" autoComplete="new-password" value={f.next} onChange={(e) => setF({ ...f, next: e.target.value })} required /></label>
        <div><button className="primary">Change password</button></div>
      </form>
    </div>
  );
}
