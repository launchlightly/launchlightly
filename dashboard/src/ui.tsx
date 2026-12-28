import { createPortal } from 'react-dom';
import { ReactNode, useCallback, useEffect, useState } from 'react';
import { ActionIcon, Badge, Box, Button, Card, Code, CopyButton, Group, Select, SelectProps, Skeleton, Stack, Switch as Toggle, Table, TagsInput, Text, Title, Tooltip, showToast } from './kit';
import { createContext, useContext } from 'react';

/** The environment switch, shown in the header of the pages that depend on the environment. */
export const EnvSwitch = createContext<ReactNode>(null);

const VAR_COLORS = ['#d25a12', '#2a78d6', '#1f9d55', '#0d9488', '#db2777', '#65a30d', '#ca8a04', '#0891b2'];
export const varColor = (i: number) => VAR_COLORS[i % VAR_COLORS.length];

export function VarBadge({ i }: { i: number }) {
  return <span className="badge-var" style={{ background: varColor(i) }}>{i + 1}</span>;
}

export const Dot = ({ color }: { color?: string }) => <span className="dot" style={{ background: color }} />;

export function Switch({ on, onChange, disabled, label }: { on: boolean; onChange: (v: boolean) => void; disabled?: boolean; label: string }) {
  return <Toggle checked={on} disabled={disabled} label={label} onClick={(e) => e.stopPropagation()} onChange={onChange} />;
}

/** Mounted by the caller when needed. */
export function Modal({ title, children, onClose, wide }: { title: string; children: ReactNode; onClose: () => void; wide?: boolean }) {
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [onClose]);
  return createPortal(
    <div className="modal-layer">
      <div className="scrim" />
      <div className="modal-wrap" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
        <div className="modal" role="dialog" aria-modal="true" aria-label={title} data-wide={wide || undefined}
          ref={(el) => { if (el && !el.contains(document.activeElement)) el.querySelector<HTMLElement>('[data-autofocus], input, textarea, select, button')?.focus(); }}>
          <div className="modal-head"><h2 className="t-h2">{title}</h2></div>
          <div className="modal-body">{children}</div>
        </div>
      </div>
    </div>, document.body);
}

export const Actions = ({ children }: { children: ReactNode }) => <Group justify="flex-end" gap="sm" mt="lg">{children}</Group>;

export const useToast = () => useCallback((text: string, error?: boolean) => showToast(text, error), []);

export function CopyBox({ value }: { value: string; secret?: boolean }) {
  return (
    <Group gap="xs" wrap="nowrap">
      <Code style={{ flex: 1, overflowWrap: 'anywhere', padding: '8px 10px' }}>{value}</Code>
      <CopyButton value={value}>
        {({ copied, copy }) => (
          <Tooltip label={copied ? 'Copied' : 'Copy'} withArrow>
            <ActionIcon variant={copied ? 'filled' : 'light'} color={copied ? 'teal' : undefined} size="lg" aria-label="Copy" onClick={copy}>{copied ? '✓' : '⧉'}</ActionIcon>
          </Tooltip>
        )}
      </CopyButton>
    </Group>
  );
}

/** A list of strings shown as chips. Enter or a comma adds one. */
export function ListInput({ value, onChange, placeholder, label }: { value: string[]; onChange: (v: string[]) => void; placeholder?: string; label?: string }) {
  return <TagsInput label={label} value={value} onChange={(v) => onChange(v.map((x) => x.trim()).filter(Boolean))}
    placeholder={value.length ? undefined : placeholder} />;
}

export function Pick(props: SelectProps & { onChange: (v: string) => void }) {
  return <Select {...props} />;
}

export function PageHeader({ title, sub, action }: { title: ReactNode; sub?: ReactNode; action?: ReactNode }) {
  const env = useContext(EnvSwitch);
  return (
    <Group justify="space-between" align="flex-start">
      <Box><Title order={1}>{title}</Title>{sub && <Text c="dimmed" component="div" mt={4}>{sub}</Text>}</Box>
      <Group gap={8}>{env}{action}</Group>
    </Group>
  );
}

export function Panel({ title, sub, action, children, flush, className }: { title?: ReactNode; sub?: ReactNode; action?: ReactNode; children?: ReactNode; flush?: boolean; className?: string }) {
  return (
    <Card padding={0} className={className}>
      {(title || action) && (
        <Group justify="space-between" px="lg" py="md" wrap="nowrap" align="flex-start">
          <Box>{title && <Title order={3}>{title}</Title>}{sub && <Text size="sm" c="dimmed" component="div">{sub}</Text>}</Box>
          {action}
        </Group>
      )}
      {flush ? children : <Stack gap="sm" px="lg" pb="lg" pt={title || action ? 0 : 'lg'}>{children}</Stack>}
    </Card>
  );
}

export function DataTable({ head, children, min = 640 }: { head?: ReactNode[]; children: ReactNode; min?: number }) {
  return (
    <Table.ScrollContainer minWidth={min}>
      <Table highlightOnHover verticalSpacing="sm" horizontalSpacing="lg">
        {head && <Table.Thead><Table.Tr>{head.map((h, i) => <Table.Th key={i}>{h}</Table.Th>)}</Table.Tr></Table.Thead>}
        <Table.Tbody className="stagger">{children}</Table.Tbody>
      </Table>
    </Table.ScrollContainer>
  );
}

export function Empty({ children, loading }: { children: ReactNode; loading?: boolean }) {
  if (loading) return <Stack p="lg" gap="sm" aria-busy="true">{[90, 70, 80].map((w) => <Skeleton key={w} height={14} width={`${w}%`} radius="xl" />)}</Stack>;
  return <Text c="dimmed" ta="center" py="xl" px="lg">{children}</Text>;
}

export const Pill = ({ on, children }: { on?: boolean; children: ReactNode }) => <Badge variant="light" color={on ? 'teal' : 'gray'} style={{ flex: 'none' }}>{children}</Badge>;
export const Json = ({ value }: { value: unknown }) => <Code block mah={300}>{typeof value === 'string' ? value : JSON.stringify(value, null, 2) ?? '—'}</Code>;

export function useAsync<T>(fn: () => Promise<T>, deps: unknown[]): { data: T | undefined; error: string | null; reload: () => void; loading: boolean } {
  const [data, setData] = useState<T>();
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let live = true;
    setLoading(true);
    fn().then((d) => { if (live) { setData(d); setError(null); } })
      .catch((e) => { if (live) setError(e.message); })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, tick]);
  return { data, error, loading, reload: () => setTick((t) => t + 1) };
}
