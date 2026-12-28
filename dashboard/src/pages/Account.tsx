import { Box, Button, PasswordInput, Stack } from '@mantine/core';
import { PageHeader, Panel, useToast } from '../ui';
import { useState } from 'react';
import { api } from '../api';
import { PageProps } from '../nav';

export function AccountPage({ user }: PageProps) {
  const toast = useToast();
  const [f, setF] = useState({ current: '', next: '' });
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    try { await api('/auth/password', { body: f }); setF({ current: '', next: '' }); toast('Password changed. Other sessions were signed out.'); }
    catch (x: any) { toast(x.message, true); }
  };
  return (
    <Stack gap="lg">
      <PageHeader title="Your account" sub={`${user.email} · ${user.role}`} />
      <Box maw={440}>
        <Panel title="Change password">
          <form onSubmit={submit}>
            <Stack>
              <PasswordInput label="Current password" autoComplete="current-password" value={f.current} onChange={(e) => setF({ ...f, current: e.target.value })} required />
              <PasswordInput label="New password (10 characters or more)" autoComplete="new-password" value={f.next} onChange={(e) => setF({ ...f, next: e.target.value })} required />
              <div><Button type="submit">Change password</Button></div>
            </Stack>
          </form>
        </Panel>
      </Box>
    </Stack>
  );
}
