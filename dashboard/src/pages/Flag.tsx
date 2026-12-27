import { useEffect, useMemo, useState } from 'react';
import { CodeRefs } from './CodeRefs';
import { FlagTriggers } from './Integrations';
import { FlagRelease } from './Release';
import { ago, api, Clause, EnvConfig, Flag, FlagSummary, fmtValue, newRuleId, OPERATORS, Rule, Serve, Variation } from '../api';
import { canWrite, go, PageProps } from '../nav';
import { ListInput, Modal, Switch, useAsync, useToast, VarBadge } from '../ui';
import { AuditList } from './Audit';
import { FlagInsights } from './Insights';
import { Schedule } from './Schedule';

const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v));
const strip = (c: EnvConfig) => { const { _version, lastModified, ...rest } = c as any; return rest as EnvConfig; };

function VariationSelect({ value, variations, onChange, allowNone }: { value: number | null | undefined; variations: Variation[]; onChange: (v: number | null) => void; allowNone?: boolean }) {
  return (
    <select value={value ?? ''} onChange={(e) => onChange(e.target.value === '' ? null : Number(e.target.value))}>
      {allowNone && <option value="">No variation (SDK default value)</option>}
      {variations.map((v, i) => <option key={i} value={i}>{i + 1}. {v.name ? `${v.name} (${fmtValue(v.value)})` : fmtValue(v.value)}</option>)}
    </select>
  );
}

function ServeEditor({ serve, variations, onChange, readOnly }: { serve: Serve; variations: Variation[]; onChange: (s: Serve) => void; readOnly: boolean }) {
  const isRollout = !!serve.rollout;
  const weights = variations.map((_, i) => serve.rollout?.variations.find((w) => w.variation === i)?.weight ?? 0);
  const total = weights.reduce((a, b) => a + b, 0);
  return (
    <fieldset disabled={readOnly} style={{ border: 0, padding: 0, margin: 0 }}>
      <div className="serve">
        <span className="muted">Serve</span>
        <select value={isRollout ? 'rollout' : String(serve.variation ?? 0)} onChange={(e) => {
          if (e.target.value === 'rollout') {
            const even = Math.floor(100000 / variations.length);
            onChange({ rollout: { variations: variations.map((_, i) => ({ variation: i, weight: i === 0 ? 100000 - even * (variations.length - 1) : even })), bucketBy: 'key' } });
          } else onChange({ variation: Number(e.target.value) });
        }}>
          {variations.map((v, i) => <option key={i} value={i}>{i + 1}. {v.name ? `${v.name} (${fmtValue(v.value)})` : fmtValue(v.value)}</option>)}
          <option value="rollout">A percentage rollout</option>
        </select>
      </div>
      {isRollout && (
        <div className="rollout" style={{ marginTop: 8 }}>
          {variations.map((v, i) => (
            <label key={i}><VarBadge i={i} />
              <input type="number" min={0} max={100} step={0.001} aria-label={`Percent for variation ${i + 1}`} value={weights[i] / 1000}
                onChange={(e) => {
                  const w = Math.round(Number(e.target.value) * 1000);
                  onChange({ rollout: { ...serve.rollout!, variations: variations.map((_, j) => ({ variation: j, weight: j === i ? w : weights[j] })) } });
                }} />%
            </label>
          ))}
          <label>by <input style={{ width: 110 }} value={serve.rollout!.bucketBy ?? 'key'} onChange={(e) => onChange({ rollout: { ...serve.rollout!, bucketBy: e.target.value } })} /></label>
          <label>kind <input style={{ width: 90 }} value={serve.rollout!.contextKind ?? 'user'} onChange={(e) => onChange({ rollout: { ...serve.rollout!, contextKind: e.target.value } })} /></label>
          <span className={total === 100000 ? 'muted small' : 'danger-text small'}>{total / 1000}% of 100%</span>
        </div>
      )}
    </fieldset>
  );
}

function ClauseRow({ clause, onChange, onRemove, segments, first }: { clause: Clause; onChange: (c: Clause) => void; onRemove: () => void; segments: string[]; first: boolean }) {
  const opDef = OPERATORS.find((o) => o.op === clause.op);
  const isSeg = clause.op === 'segmentMatch';
  const values = clause.values.map(String);
  const setValues = (vs: string[]) => onChange({ ...clause, values: opDef?.numeric ? vs.map(Number) : vs });
  return (
    <>
      {!first && <div className="and">AND</div>}
      <input aria-label="Context kind" value={clause.contextKind ?? 'user'} disabled={isSeg} onChange={(e) => onChange({ ...clause, contextKind: e.target.value })} />
      <input aria-label="Attribute" placeholder="attribute, e.g. email" value={isSeg ? '' : clause.attribute} disabled={isSeg} onChange={(e) => onChange({ ...clause, attribute: e.target.value })} />
      <select aria-label="Operator" value={clause.op} onChange={(e) => onChange({ ...clause, op: e.target.value, attribute: e.target.value === 'segmentMatch' ? 'segmentMatch' : clause.attribute === 'segmentMatch' ? 'key' : clause.attribute })}>
        {OPERATORS.map((o) => <option key={o.op} value={o.op}>{o.label}</option>)}
      </select>
      {isSeg && segments.length > 0
        ? <select aria-label="Segment" value={values[0] ?? ''} onChange={(e) => setValues([e.target.value])}>
            <option value="" disabled>Pick a segment</option>
            {segments.map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
        : <ListInput rows={1} value={values} onChange={setValues} placeholder={isSeg ? 'segment keys' : 'values, comma separated'} />}
      <label className="row small"><input type="checkbox" checked={!!clause.negate} onChange={(e) => onChange({ ...clause, negate: e.target.checked })} /> not</label>
      <button className="ghost" type="button" aria-label="Remove condition" onClick={onRemove}>✕</button>
    </>
  );
}

function RuleEditor({ rule, index, count, variations, segments, readOnly, onChange, onRemove, onMove }: {
  rule: Rule; index: number; count: number; variations: Variation[]; segments: string[]; readOnly: boolean;
  onChange: (r: Rule) => void; onRemove: () => void; onMove: (d: -1 | 1) => void;
}) {
  return (
    <div className="rule">
      <div className="spread" style={{ marginBottom: 8 }}>
        <input placeholder={`Rule ${index + 1} description (optional)`} value={rule.description ?? ''} disabled={readOnly}
          onChange={(e) => onChange({ ...rule, description: e.target.value })} style={{ fontWeight: 600, minWidth: 260 }} />
        {!readOnly && <div className="row">
          <button className="ghost" type="button" disabled={index === 0} onClick={() => onMove(-1)} aria-label="Move rule up">↑</button>
          <button className="ghost" type="button" disabled={index === count - 1} onClick={() => onMove(1)} aria-label="Move rule down">↓</button>
          <button className="ghost" type="button" onClick={onRemove}>Delete rule</button>
        </div>}
      </div>
      <fieldset disabled={readOnly} style={{ border: 0, padding: 0, margin: 0 }}>
        <div className="clause">
          {rule.clauses.map((c, i) => (
            <ClauseRow key={i} first={i === 0} clause={c} segments={segments}
              onChange={(nc) => onChange({ ...rule, clauses: rule.clauses.map((x, j) => (j === i ? nc : x)) })}
              onRemove={() => onChange({ ...rule, clauses: rule.clauses.filter((_, j) => j !== i) })} />
          ))}
        </div>
        <button type="button" className="link small" onClick={() => onChange({ ...rule, clauses: [...rule.clauses, { contextKind: 'user', attribute: 'key', op: 'in', values: [] }] })}>+ Add condition</button>
      </fieldset>
      <ServeEditor serve={rule} variations={variations} readOnly={readOnly}
        onChange={(s) => onChange({ id: rule.id, description: rule.description, clauses: rule.clauses, ...s })} />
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
    <div className="stack">
      <div className="card">
        <div className="spread">
          <div className="row"><Switch label="Flag on or off" on={cfg.on} disabled={readOnly} onChange={(on) => set({ on })} />
            <b>{cfg.on ? 'On: targeting below decides what each context gets' : 'Off: everyone gets the off variation'}</b></div>
          <span className="muted small">Version {original._version} · changed {original.lastModified ? ago(original.lastModified) : 'never'}</span>
        </div>
      </div>

      <div className="card">
        <div className="section-title"><h3>Prerequisites</h3>
          {!readOnly && <button className="link small" onClick={() => set({ prerequisites: [...cfg.prerequisites, { key: '', variation: 0 }] })}>+ Add prerequisite</button>}</div>
        {cfg.prerequisites.length === 0 && <p className="muted small">None. Add one to serve this flag only when another flag serves a given variation.</p>}
        {cfg.prerequisites.map((p, i) => {
          const pf = allFlags.find((f) => f.key === p.key);
          return (
            <fieldset key={i} disabled={readOnly} className="row" style={{ border: 0, padding: 0, marginBottom: 6 }}>
              <select value={p.key} onChange={(e) => set({ prerequisites: cfg.prerequisites.map((x, j) => (j === i ? { key: e.target.value, variation: 0 } : x)) })}>
                <option value="" disabled>Pick a flag</option>
                {allFlags.filter((f) => f.key !== flag.key && !f.archived).map((f) => <option key={f.key} value={f.key}>{f.name}</option>)}
              </select>
              <span className="muted">serves</span>
              {pf && <VariationSelect value={p.variation} variations={pf.variations} onChange={(v) => set({ prerequisites: cfg.prerequisites.map((x, j) => (j === i ? { ...x, variation: v ?? 0 } : x)) })} />}
              <button className="ghost" onClick={() => set({ prerequisites: cfg.prerequisites.filter((_, j) => j !== i) })} aria-label="Remove prerequisite">✕</button>
            </fieldset>
          );
        })}
      </div>

      <div className="card">
        <div className="section-title"><h3>Individual targets</h3>
          {!readOnly && <div className="row small"><input placeholder="context kind, e.g. organization" value={newKind} onChange={(e) => setNewKind(e.target.value)} />
            <button disabled={!newKind.trim()} onClick={() => { setTargets(0, newKind.trim(), ['']); setNewKind(''); }}>Add kind</button></div>}</div>
        {kinds.map((kind) => (
          <div key={kind} className="stack" style={{ marginBottom: 10 }}>
            <div className="small muted">Context kind <b>{kind}</b>: keys that always get a variation</div>
            {vars.map((v, i) => (
              <fieldset key={i} disabled={readOnly} className="row" style={{ border: 0, padding: 0 }}>
                <VarBadge i={i} /><span className="mono small" style={{ width: 120, overflow: 'hidden', textOverflow: 'ellipsis' }}>{fmtValue(v.value)}</span>
                <div className="grow"><ListInput rows={1} value={targetsFor(i, kind)} onChange={(vals) => setTargets(i, kind, vals)} placeholder="context keys, comma separated" /></div>
              </fieldset>
            ))}
          </div>
        ))}
      </div>

      <div className="card">
        <div className="section-title"><h3>Rules</h3>
          {!readOnly && <button className="link small" onClick={() => set({ rules: [...cfg.rules, { id: newRuleId(), clauses: [{ contextKind: 'user', attribute: 'email', op: 'endsWith', values: [] }], variation: 0 }] })}>+ Add rule</button>}</div>
        {cfg.rules.length === 0 && <p className="muted small">No rules. The first rule whose conditions all match decides the variation.</p>}
        {cfg.rules.map((r, i) => (
          <RuleEditor key={r.id} rule={r} index={i} count={cfg.rules.length} variations={vars} segments={segments} readOnly={readOnly}
            onChange={(nr) => set({ rules: cfg.rules.map((x, j) => (j === i ? nr : x)) })}
            onRemove={() => set({ rules: cfg.rules.filter((_, j) => j !== i) })}
            onMove={(d) => { const rules = [...cfg.rules]; [rules[i], rules[i + d]] = [rules[i + d], rules[i]]; set({ rules }); }} />
        ))}
      </div>

      <div className="card">
        <h3>Default rule</h3>
        <p className="muted small">What everyone else gets while the flag is on.</p>
        <ServeEditor serve={cfg.fallthrough} variations={vars} readOnly={readOnly} onChange={(fallthrough) => set({ fallthrough })} />
      </div>

      <div className="card">
        <h3>Off variation</h3>
        <fieldset disabled={readOnly} style={{ border: 0, padding: 0, margin: 0 }}>
          <VariationSelect value={cfg.offVariation} variations={vars} allowNone onChange={(offVariation) => set({ offVariation })} />
        </fieldset>
      </div>

      {dirty && !readOnly && (
        <div className="savebar">
          <span className="muted">Unsaved changes to {flag.name}</span>
          <button onClick={() => setCfg(clone(strip(original)))}>Discard</button>
          <button className="primary" onClick={() => setReview(true)}>Review and save</button>
        </div>
      )}
      {review && (
        <Modal title="Review changes" onClose={() => setReview(false)} wide>
          <div className="diff">
            <div><div className="small muted">Before</div><pre className="json">{JSON.stringify(strip(original), null, 2)}</pre></div>
            <div><div className="small muted">After</div><pre className="json">{JSON.stringify(cfg, null, 2)}</pre></div>
          </div>
          <label className="field" style={{ marginTop: 12 }}><span>Comment (shown in the audit log)</span>
            <input value={comment} onChange={(e) => setComment(e.target.value)} placeholder="Why this change?" autoFocus /></label>
          <div className="modal-actions"><button onClick={() => setReview(false)}>Back</button><button className="primary" disabled={busy} onClick={save}>Save changes</button></div>
        </Modal>
      )}
    </div>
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
  return (
    <div className="stack">
      <fieldset disabled={readOnly} className="card stack" style={{ margin: 0 }}>
        <div className="grid2">
          <label className="field"><span>Name</span><input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></label>
          <label className="field"><span>Tags</span><input value={f.tags} onChange={(e) => setF({ ...f, tags: e.target.value })} /></label>
        </div>
        <label className="field"><span>Description</span><textarea value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></label>
        <div className="row wrap">
          <label className="row"><input type="checkbox" checked={f.temporary} onChange={(e) => setF({ ...f, temporary: e.target.checked })} /> Temporary</label>
          <label className="row"><input type="checkbox" checked={f.usingEnvironmentId} onChange={(e) => setF({ ...f, usingEnvironmentId: e.target.checked })} /> Available to browser SDKs (client-side ID)</label>
          <label className="row"><input type="checkbox" checked={f.usingMobileKey} onChange={(e) => setF({ ...f, usingMobileKey: e.target.checked })} /> Available to mobile SDKs (mobile key)</label>
        </div>
        <div>
          <h3>Variations</h3>
          {f.variations.map((v, i) => (
            <div className="vari" key={i}>
              <VarBadge i={i} />
              <input className="mono" value={v.value} disabled={flag.kind === 'boolean'} aria-label={`Variation ${i + 1} value`}
                onChange={(e) => setF({ ...f, variations: f.variations.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)) })} />
              <input placeholder="Name (optional)" value={v.name} aria-label={`Variation ${i + 1} name`}
                onChange={(e) => setF({ ...f, variations: f.variations.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)) })} />
              {flag.kind !== 'boolean' && f.variations.length > 1
                ? <button className="ghost" aria-label="Remove variation" onClick={() => setF({ ...f, variations: f.variations.filter((_, j) => j !== i) })}>✕</button> : <span />}
            </div>
          ))}
          {flag.kind !== 'boolean' && <button onClick={() => setF({ ...f, variations: [...f.variations, { value: '', name: '' }] })}>Add variation</button>}
        </div>
        <div><button className="primary" onClick={save}>Save settings</button></div>
      </fieldset>

      {envNames.length > 1 && !readOnly && (
        <div className="card stack">
          <h3>Copy targeting between environments</h3>
          <div className="row wrap">
            <select value={copy.source} onChange={(e) => setCopy({ ...copy, source: e.target.value })}>{envNames.map((n) => <option key={n}>{n}</option>)}</select>
            <span>to</span>
            <select value={copy.target} onChange={(e) => setCopy({ ...copy, target: e.target.value })}>{envNames.map((n) => <option key={n}>{n}</option>)}</select>
            <button disabled={copy.source === copy.target} onClick={doCopy}>Copy rules and targets</button>
          </div>
          <p className="muted small">The target keeps its own on or off state.</p>
        </div>
      )}

      {!readOnly && (
        <div className="card stack">
          <h3>Archive</h3>
          {flag.archived
            ? <div className="row"><button onClick={() => archive(false)}>Restore flag</button>{isAdmin && <button className="danger" onClick={remove}>Delete for good</button>}</div>
            : <div className="row"><button className="danger" onClick={() => archive(true)}>Archive flag</button>
                <span className="muted small">SDKs stop receiving it and fall back to the default value in code.</span></div>}
        </div>
      )}
    </div>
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

  if (flag.error) return <div className="card empty">{flag.error} <a href={`#/projects/${project.key}/flags`}>Back to flags</a></div>;
  if (!flag.data) return <div className="muted">Loading…</div>;
  const f = flag.data;
  return (
    <div>
      <a href={`#/projects/${project.key}/flags`} className="small">← All flags</a>
      <div className="spread" style={{ marginTop: 8 }}>
        <div>
          <h1>{f.name} {f.archived && <span className="tag">archived</span>}</h1>
          <div className="mono muted">{f.key}</div>
          {f.description && <p>{f.description}</p>}
        </div>
      </div>
      <div className="tabs" role="tablist">
        {(['targeting', 'insights', 'release', 'triggers', 'code', 'settings', 'history'] as const).map((t) => <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? 'active' : ''} onClick={() => setTab(t)}>{t === 'code' ? 'Code references' : t[0].toUpperCase() + t.slice(1)}</button>)}
      </div>
      {tab === 'targeting' && (
        <>
          <div className="env-tabs" style={{ marginBottom: 12 }}>
            {project.environments.map((e) => (
              <button key={e.key} className={e.key === envKey ? 'active' : ''} onClick={() => setEnvKey(e.key)}>
                <span className="dot" style={{ background: e.color }} />{e.name}
                <span className={`pill ${f.environments[e.key]?.on ? 'on' : 'off'}`}>{f.environments[e.key]?.on ? 'On' : 'Off'}</span>
              </button>
            ))}
          </div>
          {f.environments[envKey] && <Targeting key={envKey} flag={f} envKey={envKey} project={project.key} readOnly={readOnly || f.archived}
            allFlags={all.data?.items ?? []} segments={segments} onSaved={flag.reload} />}
          {f.environments[envKey] && !f.archived && <div style={{ marginTop: 12 }}><Schedule project={project.key} envKey={envKey} flagKey={f.key} readOnly={readOnly} /></div>}
        </>
      )}
      {tab === 'insights' && <FlagInsights project={project.key} envKey={envKey} flagKey={f.key} variations={f.variations} />}
      {tab === 'settings' && <Settings flag={f} project={project.key} readOnly={readOnly} isAdmin={user.role === 'admin'} onSaved={flag.reload}
        envNames={project.environments.map((e) => e.key)} />}
      {tab === 'release' && <FlagRelease project={project} flag={f} envKey={envKey} canEdit={!readOnly} />}
      {tab === 'triggers' && <FlagTriggers project={project.key} flagKey={f.key} envKey={envKey} envName={project.environments.find((e) => e.key === envKey)?.name ?? envKey} canEdit={!readOnly} />}
      {tab === 'code' && <CodeRefs project={project.key} flagKey={f.key} />}
      {tab === 'history' && <AuditList project={project.key} filter={{ kind: 'flag', key: f.key }} />}
    </div>
  );
}
