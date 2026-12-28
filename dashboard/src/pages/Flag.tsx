import { useEffect, useMemo, useState } from 'react';
import { ActionIcon, Affix, Anchor, Badge, Button, Checkbox, Fieldset, Group, Paper, Progress, SimpleGrid, Stack, Tabs, Text, Textarea, TextInput, Title, Transition } from '@mantine/core';
import { CodeRefs } from './CodeRefs';
import { FlagTriggers } from './Integrations';
import { FlagRelease } from './Release';
import { ago, api, Clause, EnvConfig, Flag, FlagSummary, fmtValue, newRuleId, OPERATORS, Rule, Serve, Variation } from '../api';
import { canWrite, go, PageProps } from '../nav';
import { Actions, Dot, Empty, Json, ListInput, Modal, Panel, Pick, Pill, Switch, useAsync, useToast, VarBadge, varColor } from '../ui';
import { AuditList } from './Audit';
import { FlagInsights } from './Insights';
import { Schedule } from './Schedule';

const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v));
const strip = (c: EnvConfig) => { const { _version, lastModified, ...rest } = c as any; return rest as EnvConfig; };
const varLabel = (v: Variation, i: number) => `${i + 1}. ${v.name ? `${v.name} (${fmtValue(v.value)})` : fmtValue(v.value)}`;
/** A fieldset with no border, so that "disabled" reaches every control inside. */
const Lock = ({ disabled, children }: { disabled: boolean; children: React.ReactNode }) => <Fieldset variant="unstyled" disabled={disabled} m={0} p={0}>{children}</Fieldset>;
const Word = ({ children }: { children: React.ReactNode }) => <Text size="xs" fw={700} c="dimmed">{children}</Text>;

function VariationSelect({ value, variations, onChange, allowNone, disabled }: { value: number | null | undefined; variations: Variation[]; onChange: (v: number | null) => void; allowNone?: boolean; disabled?: boolean }) {
  return <Pick aria-label="Variation" w={260} disabled={disabled} value={value === null || value === undefined ? 'none' : String(value)} onChange={(v) => onChange(v === 'none' ? null : Number(v))}
    data={[...(allowNone ? [{ value: 'none', label: 'No variation (SDK default value)' }] : []), ...variations.map((v, i) => ({ value: String(i), label: varLabel(v, i) }))]} />;
}

function ServeEditor({ serve, variations, onChange, readOnly }: { serve: Serve; variations: Variation[]; onChange: (s: Serve) => void; readOnly: boolean }) {
  const isRollout = !!serve.rollout;
  const weights = variations.map((_, i) => serve.rollout?.variations.find((w) => w.variation === i)?.weight ?? 0);
  const total = weights.reduce((a, b) => a + b, 0);
  const pick = (value: string) => {
    if (value === 'rollout') {
      const even = Math.floor(100000 / variations.length);
      onChange({ rollout: { variations: variations.map((_, i) => ({ variation: i, weight: i === 0 ? 100000 - even * (variations.length - 1) : even })), bucketBy: 'key' } });
    } else onChange({ variation: Number(value) });
  };
  return (
    <Stack gap="xs">
      <Group gap="sm">
        <Word>SERVE</Word>
        <Pick aria-label="Serve" w={260} disabled={readOnly} value={isRollout ? 'rollout' : String(serve.variation ?? 0)} onChange={pick}
          data={[...variations.map((v, i) => ({ value: String(i), label: varLabel(v, i) })), { value: 'rollout', label: 'A percentage rollout' }]} />
      </Group>
      {isRollout && (
        <Stack gap="xs" className="page">
          <Group gap="md">
            {variations.map((_, i) => (
              <Group key={i} gap={6} wrap="nowrap"><VarBadge i={i} />
                <TextInput type="number" w={90} min={0} max={100} step={0.001} disabled={readOnly} aria-label={`Percent for variation ${i + 1}`} value={weights[i] / 1000} rightSection="%"
                  onChange={(e) => {
                    const w = Math.round(Number(e.target.value) * 1000);
                    onChange({ rollout: { ...serve.rollout!, variations: variations.map((_, j) => ({ variation: j, weight: j === i ? w : weights[j] })) } });
                  }} />
              </Group>
            ))}
            <Group gap={6} wrap="nowrap"><Text size="sm">by</Text><TextInput w={110} disabled={readOnly} aria-label="Bucket by" value={serve.rollout!.bucketBy ?? 'key'} onChange={(e) => onChange({ rollout: { ...serve.rollout!, bucketBy: e.target.value } })} /></Group>
            <Group gap={6} wrap="nowrap"><Text size="sm">kind</Text><TextInput w={100} disabled={readOnly} aria-label="Rollout context kind" value={serve.rollout!.contextKind ?? 'user'} onChange={(e) => onChange({ rollout: { ...serve.rollout!, contextKind: e.target.value } })} /></Group>
            <Text size="sm" c={total === 100000 ? 'dimmed' : 'red'}>{total / 1000}% of 100%</Text>
          </Group>
          <Progress.Root size="lg" radius="xl" transitionDuration={350}>
            {weights.map((w, i) => <Progress.Section key={i} value={w / 1000} color={varColor(i)} />)}
          </Progress.Root>
        </Stack>
      )}
    </Stack>
  );
}

function ClauseRow({ clause, onChange, onRemove, segments, first }: { clause: Clause; onChange: (c: Clause) => void; onRemove: () => void; segments: string[]; first: boolean }) {
  const opDef = OPERATORS.find((o) => o.op === clause.op);
  const isSeg = clause.op === 'segmentMatch';
  const values = clause.values.map(String);
  const setValues = (vs: string[]) => onChange({ ...clause, values: opDef?.numeric ? vs.map(Number) : vs });
  return (
    <div className="clause">
      <Word>{first ? 'IF' : 'AND'}</Word>
      <TextInput aria-label="Context kind" value={clause.contextKind ?? 'user'} disabled={isSeg} onChange={(e) => onChange({ ...clause, contextKind: e.target.value })} />
      <TextInput aria-label="Attribute" placeholder="attribute, e.g. email" value={isSeg ? '' : clause.attribute} disabled={isSeg} onChange={(e) => onChange({ ...clause, attribute: e.target.value })} />
      <Pick aria-label="Operator" value={clause.op} data={OPERATORS.map((o) => ({ value: o.op, label: o.label }))}
        onChange={(op) => onChange({ ...clause, op, attribute: op === 'segmentMatch' ? 'segmentMatch' : clause.attribute === 'segmentMatch' ? 'key' : clause.attribute })} />
      {isSeg && segments.length > 0
        ? <Pick aria-label="Segment" placeholder="Pick a segment" value={values[0] ?? null} data={segments} onChange={(v) => setValues([v])} />
        : <ListInput value={values} onChange={setValues} placeholder={isSeg ? 'segment keys' : 'values, comma separated'} />}
      <Checkbox label="not" checked={!!clause.negate} onChange={(e) => onChange({ ...clause, negate: e.currentTarget.checked })} />
      <ActionIcon variant="subtle" color="gray" aria-label="Remove condition" onClick={onRemove}>✕</ActionIcon>
    </div>
  );
}

function RuleEditor({ rule, index, count, variations, segments, readOnly, onChange, onRemove, onMove }: {
  rule: Rule; index: number; count: number; variations: Variation[]; segments: string[]; readOnly: boolean;
  onChange: (r: Rule) => void; onRemove: () => void; onMove: (d: -1 | 1) => void;
}) {
  return (
    <div className="rule page">
      <Lock disabled={readOnly}>
        <Stack gap="sm">
          <Group justify="space-between">
            <TextInput variant="filled" aria-label="Rule description" w={300} placeholder={`Rule ${index + 1} description (optional)`} value={rule.description ?? ''} disabled={readOnly}
              onChange={(e) => onChange({ ...rule, description: e.target.value })} />
            {!readOnly && <Group gap={4}>
              <ActionIcon variant="subtle" color="gray" disabled={index === 0} onClick={() => onMove(-1)} aria-label="Move rule up">↑</ActionIcon>
              <ActionIcon variant="subtle" color="gray" disabled={index === count - 1} onClick={() => onMove(1)} aria-label="Move rule down">↓</ActionIcon>
              <Button variant="subtle" color="red" size="compact-sm" onClick={onRemove}>Delete rule</Button>
            </Group>}
          </Group>
          {rule.clauses.map((c, i) => (
            <ClauseRow key={i} first={i === 0} clause={c} segments={segments}
              onChange={(nc) => onChange({ ...rule, clauses: rule.clauses.map((x, j) => (j === i ? nc : x)) })}
              onRemove={() => onChange({ ...rule, clauses: rule.clauses.filter((_, j) => j !== i) })} />
          ))}
          {!readOnly && <div><Button variant="subtle" size="compact-sm" onClick={() => onChange({ ...rule, clauses: [...rule.clauses, { contextKind: 'user', attribute: 'key', op: 'in', values: [] }] })}>+ Add condition</Button></div>}
          <ServeEditor serve={rule} variations={variations} readOnly={readOnly}
            onChange={(s) => onChange({ id: rule.id, description: rule.description, clauses: rule.clauses, ...s })} />
        </Stack>
      </Lock>
    </div>
  );
}

function Targeting({ flag, envKey, project, readOnly, allFlags, segments, onSaved }: {
  flag: Flag; envKey: string; project: string; readOnly: boolean; allFlags: FlagSummary[]; segments: string[]; onSaved: () => void;
}) {
  const toast = useToast();
  const original = flag.environments[envKey];
  const [cfg, setCfg] = useState<EnvConfig>(() => clone(strip(original)));
  const [review, setReview] = useState(false);
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { setCfg(clone(strip(original))); }, [envKey, original?._version]);
  const dirty = JSON.stringify(cfg) !== JSON.stringify(strip(original));
  const vars = flag.variations;
  const set = (patch: Partial<EnvConfig>) => setCfg({ ...cfg, ...patch });

  const save = async () => {
    setBusy(true);
    try {
      await api(`/flags/${project}/${flag.key}/environments/${envKey}`, { method: 'PUT', body: { config: cfg, version: original._version, comment } });
      toast('Saved. Connected SDKs have the change.');
      setReview(false); setComment('');
      onSaved();
    } catch (x: any) {
      if (x.code === 'approval_required') {
        // This environment needs an approved change request: file one with the same change.
        try {
          await api(`/projects/${project}/flags/${flag.key}/environments/${envKey}/approval-requests`, { body: { description: comment || 'Change from the dashboard', config: cfg } });
          toast('This environment needs approval. Your change is waiting on the Approvals page.');
          setReview(false); setComment('');
        } catch (y: any) { toast(y.message, true); }
      } else toast(x.message, true);
    } finally { setBusy(false); }
  };

  const targetsFor = (i: number, kind: string) => cfg.targets.find((t) => t.variation === i && t.contextKind === kind)?.values ?? [];
  const setTargets = (i: number, kind: string, values: string[]) => {
    const rest = cfg.targets.filter((t) => !(t.variation === i && t.contextKind === kind));
    set({ targets: values.length ? [...rest, { contextKind: kind, variation: i, values }] : rest });
  };
  const kinds = Array.from(new Set(['user', ...cfg.targets.map((t) => t.contextKind)]));
  const [newKind, setNewKind] = useState('');

  return (
    <Stack className="rise">
      <Panel className={cfg.on ? 'live' : ''}>
        <Group justify="space-between">
          <Group><Switch label="Flag on or off" on={cfg.on} disabled={readOnly} onChange={(on) => set({ on })} />
            <Text fw={700}>{cfg.on ? 'On: targeting below decides what each context gets' : 'Off: everyone gets the off variation'}</Text></Group>
          <Text size="sm" c="dimmed">Version {original._version} · changed {original.lastModified ? ago(original.lastModified) : 'never'}</Text>
        </Group>
      </Panel>

      <Panel title="Prerequisites" action={!readOnly && <Button variant="light" size="xs" onClick={() => set({ prerequisites: [...cfg.prerequisites, { key: '', variation: 0 }] })}>+ Add prerequisite</Button>}>
        {cfg.prerequisites.length === 0 && <Text size="sm" c="dimmed">None. Add one to serve this flag only when another flag serves a given variation.</Text>}
        {cfg.prerequisites.map((p, i) => {
          const pf = allFlags.find((f) => f.key === p.key);
          return (
            <Group key={i}>
              <Pick aria-label="Prerequisite flag" placeholder="Pick a flag" disabled={readOnly} value={p.key || null} data={allFlags.filter((f) => f.key !== flag.key && !f.archived).map((f) => ({ value: f.key, label: f.name }))}
                onChange={(v) => set({ prerequisites: cfg.prerequisites.map((x, j) => (j === i ? { key: v, variation: 0 } : x)) })} />
              <Text c="dimmed">serves</Text>
              {pf && <VariationSelect value={p.variation} variations={pf.variations} disabled={readOnly} onChange={(v) => set({ prerequisites: cfg.prerequisites.map((x, j) => (j === i ? { ...x, variation: v ?? 0 } : x)) })} />}
              {!readOnly && <ActionIcon variant="subtle" color="gray" onClick={() => set({ prerequisites: cfg.prerequisites.filter((_, j) => j !== i) })} aria-label="Remove prerequisite">✕</ActionIcon>}
            </Group>
          );
        })}
      </Panel>

      <Panel title="Individual targets" action={!readOnly && <Group gap="xs" wrap="nowrap">
        <TextInput size="xs" w={220} aria-label="New context kind" placeholder="context kind, e.g. organization" value={newKind} onChange={(e) => setNewKind(e.target.value)} />
        <Button size="xs" variant="light" disabled={!newKind.trim()} onClick={() => { setTargets(0, newKind.trim(), ['']); setNewKind(''); }}>Add kind</Button></Group>}>
        {kinds.map((kind) => (
          <Stack key={kind} gap="xs">
            <Text size="sm" c="dimmed">Context kind <b>{kind}</b>: keys that always get a variation</Text>
            {vars.map((v, i) => (
              <Lock key={i} disabled={readOnly}>
                <Group wrap="nowrap">
                  <VarBadge i={i} /><Text size="sm" className="mono" w={120} truncate>{fmtValue(v.value)}</Text>
                  <div style={{ flex: 1 }}><ListInput value={targetsFor(i, kind)} onChange={(vals) => setTargets(i, kind, vals)} placeholder="context keys, comma separated" /></div>
                </Group>
              </Lock>
            ))}
          </Stack>
        ))}
      </Panel>

      <Panel title="Rules" action={!readOnly && <Button variant="light" size="xs" onClick={() => set({ rules: [...cfg.rules, { id: newRuleId(), clauses: [{ contextKind: 'user', attribute: 'email', op: 'endsWith', values: [] }], variation: 0 }] })}>+ Add rule</Button>}>
        {cfg.rules.length === 0 && <Text size="sm" c="dimmed">No rules. The first rule whose conditions all match decides the variation.</Text>}
        {cfg.rules.map((r, i) => (
          <RuleEditor key={r.id} rule={r} index={i} count={cfg.rules.length} variations={vars} segments={segments} readOnly={readOnly}
            onChange={(nr) => set({ rules: cfg.rules.map((x, j) => (j === i ? nr : x)) })}
            onRemove={() => set({ rules: cfg.rules.filter((_, j) => j !== i) })}
            onMove={(d) => { const rules = [...cfg.rules]; [rules[i], rules[i + d]] = [rules[i + d], rules[i]]; set({ rules }); }} />
        ))}
      </Panel>

      <Panel title="Default rule" sub="What everyone else gets while the flag is on.">
        <ServeEditor serve={cfg.fallthrough} variations={vars} readOnly={readOnly} onChange={(fallthrough) => set({ fallthrough })} />
      </Panel>

      <Panel title="Off variation">
        <VariationSelect value={cfg.offVariation} variations={vars} allowNone disabled={readOnly} onChange={(offVariation) => set({ offVariation })} />
      </Panel>

      <Affix position={{ bottom: 20, right: 20 }} zIndex={150}>
        <Transition mounted={dirty && !readOnly} transition="slide-up" duration={280}>
          {(style) => (
            <Paper withBorder shadow="xl" radius="lg" p="sm" className="savebar" style={style}>
              <Group gap="sm">
                <Text fw={600} size="sm" px="xs">Unsaved changes to {flag.name}</Text>
                <Button variant="default" onClick={() => setCfg(clone(strip(original)))}>Discard</Button>
                <Button onClick={() => setReview(true)}>Review and save</Button>
              </Group>
            </Paper>
          )}
        </Transition>
      </Affix>
      {review && (
        <Modal title="Review changes" onClose={() => setReview(false)} wide>
          <SimpleGrid cols={{ base: 1, sm: 2 }}>
            <div><Text size="sm" c="dimmed">Before</Text><Json value={strip(original)} /></div>
            <div><Text size="sm" c="dimmed">After</Text><Json value={cfg} /></div>
          </SimpleGrid>
          <TextInput mt="md" label="Comment (shown in the audit log)" value={comment} onChange={(e) => setComment(e.target.value)} placeholder="Why this change?" data-autofocus />
          <Actions><Button variant="default" onClick={() => setReview(false)}>Back</Button><Button loading={busy} onClick={save}>Save changes</Button></Actions>
        </Modal>
      )}
    </Stack>
  );
}

function Settings({ flag, project, readOnly, isAdmin, onSaved, envNames }: { flag: Flag; project: string; readOnly: boolean; isAdmin: boolean; onSaved: () => void; envNames: string[] }) {
  const toast = useToast();
  const [f, setF] = useState(() => ({
    name: flag.name, description: flag.description, tags: flag.tags.join(', '), temporary: flag.temporary,
    usingEnvironmentId: flag.clientSideAvailability.usingEnvironmentId, usingMobileKey: flag.clientSideAvailability.usingMobileKey,
    variations: flag.variations.map((v) => ({ value: flag.kind === 'json' ? JSON.stringify(v.value) : String(v.value), name: v.name ?? '' })),
  }));
  const [copy, setCopy] = useState({ source: envNames[0] ?? '', target: envNames[1] ?? '' });
  const parse = (s: string) => (flag.kind === 'number' ? Number(s) : flag.kind === 'json' ? JSON.parse(s) : flag.kind === 'boolean' ? s === 'true' : s);
  const save = async () => {
    try {
      await api(`/flags/${project}/${flag.key}`, { method: 'PATCH', body: {
        name: f.name, description: f.description, temporary: f.temporary,
        tags: f.tags.split(',').map((t) => t.trim()).filter(Boolean),
        clientSideAvailability: { usingEnvironmentId: f.usingEnvironmentId, usingMobileKey: f.usingMobileKey },
        variations: f.variations.map((v) => ({ value: parse(v.value), ...(v.name ? { name: v.name } : {}) })),
      } });
      toast('Settings saved'); onSaved();
    } catch (x: any) { toast(x.message.includes('JSON') ? 'A JSON variation is not valid JSON' : x.message, true); }
  };
  const archive = async (archived: boolean) => {
    try { await api(`/flags/${project}/${flag.key}/archive`, { body: { archived } }); toast(archived ? 'Flag archived; SDKs now get their default value' : 'Flag restored'); onSaved(); }
    catch (x: any) { toast(x.message, true); }
  };
  const remove = async () => {
    if (!confirm(`Delete ${flag.key} for good? This cannot be undone.`)) return;
    try { await api(`/flags/${project}/${flag.key}`, { method: 'DELETE' }); go(`/projects/${project}/flags`); }
    catch (x: any) { toast(x.message, true); }
  };
  const doCopy = async () => {
    try { await api(`/flags/${project}/${flag.key}/copy`, { body: copy }); toast(`Targeting copied to ${copy.target}`); onSaved(); }
    catch (x: any) { toast(x.message, true); }
  };
  const setVariation = (i: number, patch: Partial<{ value: string; name: string }>) => setF({ ...f, variations: f.variations.map((x, j) => (j === i ? { ...x, ...patch } : x)) });
  return (
    <Stack className="rise">
      <Panel title="Details">
        <Lock disabled={readOnly}>
          <Stack>
            <SimpleGrid cols={{ base: 1, sm: 2 }}>
              <TextInput label="Name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
              <TextInput label="Tags" value={f.tags} onChange={(e) => setF({ ...f, tags: e.target.value })} />
            </SimpleGrid>
            <Textarea label="Description" autosize minRows={2} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} />
            <Group>
              <Checkbox label="Temporary" checked={f.temporary} onChange={(e) => setF({ ...f, temporary: e.currentTarget.checked })} />
              <Checkbox label="Available to browser SDKs (client-side ID)" checked={f.usingEnvironmentId} onChange={(e) => setF({ ...f, usingEnvironmentId: e.currentTarget.checked })} />
              <Checkbox label="Available to mobile SDKs (mobile key)" checked={f.usingMobileKey} onChange={(e) => setF({ ...f, usingMobileKey: e.currentTarget.checked })} />
            </Group>
            <Title order={3}>Variations</Title>
            {f.variations.map((v, i) => (
              <Group key={i} wrap="nowrap">
                <VarBadge i={i} />
                <TextInput style={{ flex: 1 }} className="mono" value={v.value} disabled={flag.kind === 'boolean'} aria-label={`Variation ${i + 1} value`} onChange={(e) => setVariation(i, { value: e.target.value })} />
                <TextInput style={{ flex: 1 }} placeholder="Name (optional)" value={v.name} aria-label={`Variation ${i + 1} name`} onChange={(e) => setVariation(i, { name: e.target.value })} />
                {flag.kind !== 'boolean' && f.variations.length > 1 && <ActionIcon variant="subtle" color="gray" aria-label="Remove variation" onClick={() => setF({ ...f, variations: f.variations.filter((_, j) => j !== i) })}>✕</ActionIcon>}
              </Group>
            ))}
            {flag.kind !== 'boolean' && <div><Button variant="default" size="xs" onClick={() => setF({ ...f, variations: [...f.variations, { value: '', name: '' }] })}>Add variation</Button></div>}
            <div><Button onClick={save}>Save settings</Button></div>
          </Stack>
        </Lock>
      </Panel>

      {envNames.length > 1 && !readOnly && (
        <Panel title="Copy targeting between environments" sub="The target keeps its own on or off state.">
          <Group>
            <Pick aria-label="Copy from" value={copy.source} data={envNames} onChange={(source) => setCopy({ ...copy, source })} />
            <Text>to</Text>
            <Pick aria-label="Copy to" value={copy.target} data={envNames} onChange={(target) => setCopy({ ...copy, target })} />
            <Button variant="default" disabled={copy.source === copy.target} onClick={doCopy}>Copy rules and targets</Button>
          </Group>
        </Panel>
      )}

      {!readOnly && (
        <Panel title="Archive">
          {flag.archived
            ? <Group><Button variant="default" onClick={() => archive(false)}>Restore flag</Button>{isAdmin && <Button color="red" variant="light" onClick={remove}>Delete for good</Button>}</Group>
            : <Group><Button color="red" variant="light" onClick={() => archive(true)}>Archive flag</Button>
                <Text size="sm" c="dimmed">SDKs stop receiving it and fall back to the default value in code.</Text></Group>}
        </Panel>
      )}
    </Stack>
  );
}

export function FlagPage({ project, envKey, setEnvKey, user, params }: PageProps) {
  const flagKey = params[0];
  const flag = useAsync(() => api<Flag>(`/flags/${project.key}/${flagKey}`), [project.key, flagKey]);
  const all = useAsync(() => api<{ items: FlagSummary[] }>(`/flags/${project.key}`), [project.key]);
  const segs = useAsync(() => api<{ items: { key: string }[] }>(`/segments/${project.key}/${envKey}`).catch(() => ({ items: [] })), [project.key, envKey]);
  const [tab, setTab] = useState<'targeting' | 'insights' | 'release' | 'triggers' | 'code' | 'settings' | 'history'>('targeting');
  const readOnly = !canWrite(user);
  const segments = useMemo(() => segs.data?.items.map((s) => s.key) ?? [], [segs.data]);

  if (flag.error) return <Panel><Empty>{flag.error} <Anchor href={`#/projects/${project.key}/flags`}>Back to flags</Anchor></Empty></Panel>;
  if (!flag.data) return <Panel flush><Empty loading>Loading</Empty></Panel>;
  const f = flag.data;
  const tabs: [string, string][] = [['targeting', 'Targeting'], ['insights', 'Insights'], ['release', 'Release'], ['triggers', 'Triggers'], ['code', 'Code references'], ['settings', 'Settings'], ['history', 'History']];
  return (
    <Stack>
      <div>
        <Anchor size="sm" href={`#/projects/${project.key}/flags`}>← All flags</Anchor>
        <Group gap="sm" mt={6}><Title order={1}>{f.name}</Title>{f.archived && <Badge color="gray">archived</Badge>}</Group>
        <Text className="mono" c="dimmed" size="sm">{f.key}</Text>
        {f.description && <Text mt="xs">{f.description}</Text>}
      </div>
      <Tabs value={tab} onChange={(v) => v && setTab(v as typeof tab)} keepMounted={false}>
        <Tabs.List mb="md">{tabs.map(([k, l]) => <Tabs.Tab key={k} value={k}>{l}</Tabs.Tab>)}</Tabs.List>
        <div className="page" key={tab}>
          {tab === 'targeting' && (
            <Stack>
              <Group gap="xs">
                {project.environments.map((e) => (
                  <Button key={e.key} variant={e.key === envKey ? 'light' : 'default'} leftSection={<Dot color={e.color} />} onClick={() => setEnvKey(e.key)}
                    rightSection={<Pill on={f.environments[e.key]?.on}>{f.environments[e.key]?.on ? 'On' : 'Off'}</Pill>}>{e.name}</Button>
                ))}
              </Group>
              {f.environments[envKey] && <Targeting key={envKey} flag={f} envKey={envKey} project={project.key} readOnly={readOnly || f.archived}
                allFlags={all.data?.items ?? []} segments={segments} onSaved={flag.reload} />}
              {f.environments[envKey] && !f.archived && <Schedule project={project.key} envKey={envKey} flagKey={f.key} readOnly={readOnly} />}
            </Stack>
          )}
          {tab === 'insights' && <FlagInsights project={project.key} envKey={envKey} flagKey={f.key} variations={f.variations} />}
          {tab === 'settings' && <Settings flag={f} project={project.key} readOnly={readOnly} isAdmin={user.role === 'admin'} onSaved={flag.reload}
            envNames={project.environments.map((e) => e.key)} />}
          {tab === 'release' && <FlagRelease project={project} flag={f} envKey={envKey} canEdit={!readOnly} />}
          {tab === 'triggers' && <FlagTriggers project={project.key} flagKey={f.key} envKey={envKey} envName={project.environments.find((e) => e.key === envKey)?.name ?? envKey} canEdit={!readOnly} />}
          {tab === 'code' && <CodeRefs project={project.key} flagKey={f.key} />}
          {tab === 'history' && <AuditList project={project.key} filter={{ kind: 'flag', key: f.key }} />}
        </div>
      </Tabs>
    </Stack>
  );
}
