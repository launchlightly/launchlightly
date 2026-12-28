// The small set of components the dashboard uses, drawn with Orangepost's classes (styles.css).
import { AnchorHTMLAttributes, ButtonHTMLAttributes, createContext, CSSProperties, HTMLAttributes, InputHTMLAttributes, ReactNode, TextareaHTMLAttributes, useContext, useEffect, useState, useSyncExternalStore } from 'react';

type Size = number | string;
const SPACE: Record<string, number> = { xs: 8, sm: 12, md: 16, lg: 20, xl: 32 };
const sp = (v?: Size) => (typeof v === 'string' && v in SPACE ? SPACE[v] : v);
const color = (c?: string) => (c === 'dimmed' ? 'var(--muted)' : c === 'teal' || c === 'green' ? 'var(--ok)' : c === 'red' ? 'var(--danger)' : c === 'orange' ? 'var(--accent)' : c);

export interface Look {
  m?: Size; mt?: Size; mb?: Size; mx?: Size | 'auto'; p?: Size; px?: Size; py?: Size; pt?: Size; pb?: Size;
  w?: Size; maw?: Size; miw?: Size; mah?: Size; flex?: Size; fz?: Size; fw?: number; lh?: number; c?: string; ta?: CSSProperties['textAlign'];
}
function split<T extends Look & { style?: CSSProperties }>(props: T) {
  const { m, mt, mb, mx, p, px, py, pt, pb, w, maw, miw, mah, flex, fz, fw, lh, c, ta, style, ...rest } = props;
  const css: CSSProperties = {
    margin: sp(m), marginTop: sp(mt), marginBottom: sp(mb), marginInline: sp(mx as Size),
    padding: sp(p), paddingInline: sp(px), paddingBlock: sp(py), paddingTop: sp(pt), paddingBottom: sp(pb),
    width: w, maxWidth: maw, minWidth: miw, maxHeight: mah, flex, fontSize: fz, fontWeight: fw, lineHeight: lh, color: color(c), textAlign: ta, ...style,
  };
  for (const k of Object.keys(css) as (keyof CSSProperties)[]) if (css[k] === undefined) delete css[k];
  return [css, rest] as const;
}
const cx = (...c: (string | false | undefined)[]) => c.filter(Boolean).join(' ');

type Div = Omit<HTMLAttributes<HTMLElement>, 'color'> & Look;
export function Box({ component: As = 'div', ...props }: Div & { component?: 'div' | 'span' }) {
  const [style, rest] = split(props);
  return <As {...rest} style={style} />;
}
export function Text({ component, span, size, truncate, ...props }: Div & { component?: 'div' | 'span' | 'p'; span?: boolean; size?: 'xs' | 'sm' | 'md' | 'lg' | 'xl'; truncate?: boolean }) {
  const As = (component ?? (span ? 'span' : 'p')) as 'p';
  const [style, rest] = split(props);
  const fontSize = size ? { xs: 12, sm: 13, md: 14, lg: 16, xl: 20 }[size] : undefined;
  return <As {...rest} style={{ fontSize, ...(truncate && { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }), ...style }} />;
}
export function Title({ order = 1, className, ...props }: Div & { order?: 1 | 2 | 3 | 4 }) {
  const As = `h${order}` as 'h1';
  const [style, rest] = split(props);
  return <As {...rest} style={style} className={cx(order === 1 && 't-h1', order === 2 && 't-h2', className)} />;
}

type Flex = Div & { grow?: boolean; gap?: Size; justify?: CSSProperties['justifyContent']; align?: CSSProperties['alignItems']; wrap?: 'wrap' | 'nowrap' };
export function Group({ grow, gap = 'md', justify, align = 'center', wrap = 'wrap', className, ...props }: Flex) {
  const [style, rest] = split(props);
  return <div {...rest} className={cx('lay', grow && 'grow', className)} style={{ flexWrap: wrap, gap: sp(gap), justifyContent: justify, alignItems: align, ...style }} />;
}
export function Stack({ gap = 'md', justify, align, className, ...props }: Flex) {
  const [style, rest] = split(props);
  return <div {...rest} className={cx('lay', className)} style={{ flexDirection: 'column', gap: sp(gap), justifyContent: justify, alignItems: align, ...style }} />;
}
export function SimpleGrid({ cols = 1, spacing = 'sm', verticalSpacing, className, ...props }: Div & { cols?: number | { base?: number; sm?: number; md?: number; lg?: number }; spacing?: Size; verticalSpacing?: Size }) {
  const [style, rest] = split(props);
  const c = typeof cols === 'number' ? { base: cols } : cols;
  return <div {...rest} className={cx('grid', className)} style={{ '--c0': c.base ?? 1, '--c1': c.sm, '--c2': c.md ?? c.lg, '--gap': `${sp(verticalSpacing ?? spacing)}px ${sp(spacing)}px`, ...style } as CSSProperties} />;
}
export function Card({ className, withBorder: _b, radius: _r, shadow: _s, padding, ...props }: Div & { withBorder?: boolean; radius?: string; shadow?: string; padding?: Size }) {
  const [style, rest] = split(props);
  return <div {...rest} className={cx('panel', className)} style={{ padding: sp(padding), ...style }} />;
}

export type ButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'color'> & Look & {
  variant?: 'filled' | 'default' | 'light' | 'subtle' | 'outline'; color?: string; size?: string; loading?: boolean;
  leftSection?: ReactNode; rightSection?: ReactNode; fullWidth?: boolean; component?: 'a'; href?: string; download?: boolean;
};
export function Button({ variant = 'filled', color: tone, size, loading, leftSection, rightSection, fullWidth, component, className, children, type = 'button', ...props }: ButtonProps) {
  const [style, rest] = split(props);
  const cls = cx('btn', tone === 'red' ? 'btn-danger' : variant === 'filled' ? 'btn-primary' : variant === 'subtle' ? 'btn-ghost' : 'btn-secondary',
    size && /xs|sm/.test(size) && 'btn-sm', component === 'a' && 'button-link', className);
  const inner = <>{leftSection}{children}{rightSection}</>;
  if (component === 'a') return <a {...(rest as AnchorHTMLAttributes<HTMLAnchorElement>)} className={cls} style={style}>{inner}</a>;
  return <button {...rest} type={type} className={cls} style={{ width: fullWidth ? '100%' : undefined, ...style }} disabled={rest.disabled || loading} aria-busy={loading || undefined}>{inner}</button>;
}
export function ActionIcon({ variant: _v, color: tone, size: _s, className, type = 'button', ...props }: ButtonProps) {
  const [style, rest] = split(props);
  return <button {...rest} type={type} className={cx('icon-btn', className)} style={{ color: tone === 'red' ? 'var(--danger)' : undefined, ...style }} />;
}
export function Anchor({ className, ...props }: AnchorHTMLAttributes<HTMLAnchorElement> & Look & { size?: string }) {
  const [style, { size, ...rest }] = split(props);
  return <a {...rest} className={cx('link', className)} style={{ fontSize: size === 'sm' ? 13 : size === 'xs' ? 12 : undefined, ...style }} />;
}

interface Wrap { label?: ReactNode; description?: ReactNode; error?: ReactNode }
type FieldLook = Wrap & Look & { className?: string; style?: CSSProperties };
type Extra = { rightSection?: ReactNode; variant?: string };
function Field({ label, description, error, children, style, className }: Wrap & { children: ReactNode; style?: CSSProperties; className?: string }) {
  return (
    <label className={cx('field', className)} style={style}>
      {label && <span className="label">{label}</span>}
      {children}
      {description && <span className="field-hint" style={{ display: 'block' }}>{description}</span>}
      {error && <span className="field-error">{error}</span>}
    </label>
  );
}
export function TextInput({ label, description, error, ...props }: Omit<InputHTMLAttributes<HTMLInputElement>, 'size' | 'color'> & FieldLook & Extra & { size?: string }) {
  const [style, { className, size: _s, rightSection, variant: _v, ...rest }] = split(props);
  const input = <input {...rest} className="input" />;
  return <Field label={label} description={description} error={error} style={style} className={className}>
    {rightSection ? <span className="lay" style={{ alignItems: 'center', gap: 6 }}>{input}<span className="caption">{rightSection}</span></span> : input}</Field>;
}
export const PasswordInput = (props: Parameters<typeof TextInput>[0]) => <TextInput type="password" {...props} />;
export function Textarea({ label, description, error, autosize: _a, minRows = 3, maxRows: _m, ...props }: Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'color'> & FieldLook & { autosize?: boolean; minRows?: number; maxRows?: number }) {
  const [style, { className, ...rest }] = split(props);
  return <Field label={label} description={description} error={error} style={style} className={className}><textarea rows={minRows} {...rest} className="input" /></Field>;
}

type Option = { value: string; label: string; disabled?: boolean };
const options = (data: (string | Option)[]) => data.map((o) => (typeof o === 'string' ? { value: o, label: o } : o));
export type SelectProps = FieldLook & { data: (string | Option)[]; value?: string | null; onChange?: (v: string) => void; disabled?: boolean; placeholder?: string; required?: boolean; size?: string; 'aria-label'?: string };
export function Select({ label, description, error, data, value, onChange, placeholder, ...props }: SelectProps) {
  const [style, { className, size: _s, ...rest }] = split(props);
  return (
    <Field label={label} description={description} error={error} style={style} className={className}>
      <select {...rest} className="input" value={value ?? ''} onChange={(e) => onChange?.(e.target.value)}>
        {(placeholder || value == null || value === '') && <option value="" disabled>{placeholder ?? ''}</option>}
        {options(data).map((o) => <option key={o.value} value={o.value} disabled={o.disabled}>{o.label}</option>)}
      </select>
    </Field>
  );
}
export function MultiSelect({ label, data, value = [], onChange, disabled, ...props }: FieldLook & { data: (string | Option)[]; value?: string[]; onChange?: (v: string[]) => void; disabled?: boolean }) {
  const [style, { className }] = split(props);
  return (
    <div className={cx('field', className)} style={style} role="group" aria-label={typeof label === 'string' ? label : undefined}>
      {label && <span className="label">{label}</span>}
      <Group gap={4}>{options(data).map((o) => {
        const on = value.includes(o.value);
        return <button key={o.value} type="button" disabled={disabled} aria-pressed={on} className={cx('chip', on && 'chip-accent')} style={{ border: 0, height: 28 }}
          onClick={() => onChange?.(on ? value.filter((x) => x !== o.value) : [...value, o.value])}>{o.label}</button>;
      })}</Group>
    </div>
  );
}
export function TagsInput({ label, value, onChange, placeholder }: { label?: ReactNode; value: string[]; onChange: (v: string[]) => void; placeholder?: string }) {
  const [text, setText] = useState('');
  const add = (s: string) => { const parts = s.split(/[,\n]/).map((x) => x.trim()).filter((x) => x && !value.includes(x)); if (parts.length) onChange([...value, ...parts]); setText(''); };
  return (
    <div className="field">
      {label && <span className="label">{label}</span>}
      <div className="chip-input">
        {value.map((v) => <span key={v} className="chip mono">{v}<button type="button" className="chip-x" aria-label={`Remove ${v}`} onClick={() => onChange(value.filter((x) => x !== v))}>×</button></span>)}
        <input value={text} placeholder={placeholder} aria-label={typeof label === 'string' ? label : placeholder} onBlur={() => add(text)}
          onChange={(e) => (e.target.value.includes(',') ? add(e.target.value) : setText(e.target.value))}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); add(text); } else if (e.key === 'Backspace' && !text) onChange(value.slice(0, -1)); }} />
      </div>
    </div>
  );
}
export function ColorInput({ label, value, onChange, disabled, ...props }: FieldLook & { value: string; onChange?: (v: string) => void; disabled?: boolean; format?: string }) {
  const [style, { className }] = split(props);
  return (
    <Field label={label} style={style} className={className}>
      <span className="lay" style={{ gap: 8 }}>
        <input type="color" aria-label="Pick a colour" value={/^#[0-9a-f]{6}$/i.test(value) ? value : '#888888'} disabled={disabled} onChange={(e) => onChange?.(e.target.value)} style={{ width: 40, height: 32, border: 0, padding: 0, background: 'none' }} />
        <input className="input mono" value={value} disabled={disabled} onChange={(e) => onChange?.(e.target.value)} />
      </span>
    </Field>
  );
}
export function FileInput({ label, onChange, accept, disabled, placeholder: _p }: { label?: ReactNode; placeholder?: string; accept?: string; disabled?: boolean; onChange: (f: File | null) => void }) {
  return <Field label={label}><input type="file" className="input" accept={accept} disabled={disabled} onChange={(e) => { onChange(e.target.files?.[0] ?? null); e.target.value = ''; }} /></Field>;
}

type Check = Omit<InputHTMLAttributes<HTMLInputElement>, 'size' | 'type'> & { label?: ReactNode };
const Checked = createContext<{ value: string[]; onChange: (v: string[]) => void } | null>(null);
export function Checkbox({ label, ...p }: Check) {
  const group = useContext(Checked);
  const v = String(p.value ?? '');
  const inGroup = group && { checked: group.value.includes(v), onChange: () => group.onChange(group.value.includes(v) ? group.value.filter((x) => x !== v) : [...group.value, v]) };
  return <label className="check"><input {...p} {...inGroup} type="checkbox" className="cb" />{label}</label>;
}
Checkbox.Group = ({ label, value, onChange, children }: { label: ReactNode; value: string[]; onChange: (v: string[]) => void; children: ReactNode }) =>
  <div role="group"><span className="label">{label}</span><Checked.Provider value={{ value, onChange }}>{children}</Checked.Provider></div>;
export const Radio = ({ label, ...p }: Check) => <label className="check"><input {...p} type="radio" />{label}</label>;
export function Switch({ checked, onChange, disabled, label, onClick }: { checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; label: string; onClick?: (e: React.MouseEvent) => void }) {
  return <button type="button" role="switch" className="toggle" aria-checked={checked} aria-label={label} disabled={disabled} onClick={(e) => { onClick?.(e); onChange(!checked); }} />;
}
export function Fieldset({ legend, children, variant, ...props }: React.FieldsetHTMLAttributes<HTMLFieldSetElement> & Look & { legend?: ReactNode; variant?: 'unstyled' }) {
  const [css, rest] = split(props);
  const style = variant === 'unstyled' ? { border: 0, ...css } : css;
  return <fieldset {...rest} style={style}>{legend && <legend>{legend}</legend>}{children}</fieldset>;
}

export function Badge({ variant, color: tone, size: _s, className, ...props }: Div & { variant?: string; color?: string; size?: string }) {
  const [style, rest] = split(props);
  const c = tone === 'teal' || tone === 'green' ? { background: 'var(--ok-soft)', color: 'var(--ok)' } : undefined;
  return <span {...rest} className={cx('chip', variant === 'outline' && 'chip-outline', tone === 'red' && 'chip-danger', tone === 'orange' && 'chip-warn', className)} style={{ ...c, ...style }} />;
}
export function Code({ block, className, ...props }: Div & { block?: boolean }) {
  const [style, rest] = split(props);
  return block ? <pre {...rest} className={cx('code-block', className)} style={style} /> : <code {...rest} className={className} style={style} />;
}
export function Table({ children, ...props }: Div & { highlightOnHover?: boolean; verticalSpacing?: string; horizontalSpacing?: string }) {
  const [style, { highlightOnHover: _h, verticalSpacing: _v, horizontalSpacing: _z, className, ...rest }] = split(props);
  return <table {...rest} className={cx('dt', className)} style={style}>{children}</table>;
}
Table.ScrollContainer = ({ minWidth, children }: { minWidth: number; children: ReactNode }) => <div className="stack-scroll"><div style={{ minWidth }}>{children}</div></div>;
Table.Thead = (p: HTMLAttributes<HTMLTableSectionElement>) => <thead {...p} />;
Table.Tbody = (p: HTMLAttributes<HTMLTableSectionElement>) => <tbody {...p} />;
Table.Tr = (p: HTMLAttributes<HTMLTableRowElement>) => <tr {...p} />;
Table.Th = (props: React.ThHTMLAttributes<HTMLTableCellElement> & Look) => { const [style, rest] = split(props); return <th {...rest} style={style} />; };
Table.Td = (props: React.TdHTMLAttributes<HTMLTableCellElement> & Look) => { const [style, rest] = split(props); return <td {...rest} style={style} />; };

export function Progress({ value, color: tone, ...props }: Look & { value: number; color?: string; size?: string; animated?: boolean; transitionDuration?: number }) {
  const [style] = split(props);
  return <div className="progress" style={style} role="progressbar" aria-valuenow={Math.round(value)}><i style={{ width: `${value}%`, background: color(tone) }} /></div>;
}
Progress.Root = ({ children, miw }: { children: ReactNode; miw?: number; size?: string; radius?: string; transitionDuration?: number }) =>
  <div className="progress lay" style={{ height: 6, minWidth: miw }}>{children}</div>;
Progress.Section = ({ value, color: tone, title }: { value: number; color?: string; title?: string }) =>
  <span title={title} style={{ width: `${value}%`, background: tone === 'gray' ? 'var(--faint)' : tone, transition: 'width var(--t-slow) var(--ease)' }} />;
export function List({ children }: { children: ReactNode; size?: string }) { return <ul style={{ margin: 0, paddingLeft: 18 }}>{children}</ul>; }
List.Item = ({ children }: { children: ReactNode }) => <li>{children}</li>;
export const Avatar = ({ name }: { name: string; color?: string; radius?: string }) =>
  <span className="tile" aria-hidden="true" style={{ width: 28, height: 28, fontSize: 11, fontWeight: 600 }}>{name.split(/[\s@]+/).slice(0, 2).map((w) => w[0]?.toUpperCase()).join('')}</span>;
export const Skeleton = ({ height, width }: { height: number; width: string; radius?: string }) => <div className="skeleton" style={{ height, width }} />;
export const Loader = () => <div className="spinner" role="status" aria-label="Loading" />;
export const Alert = ({ color: tone, children }: { color?: string; variant?: string; children: ReactNode }) => <div className="callout" data-tone={tone === 'red' ? 'danger' : 'accent'} role="alert">{children}</div>;

export function CopyButton({ value, children }: { value: string; children: (s: { copied: boolean; copy: () => void }) => ReactNode }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => { if (!copied) return; const t = setTimeout(() => setCopied(false), 1500); return () => clearTimeout(t); }, [copied]);
  return <>{children({ copied, copy: () => { void navigator.clipboard.writeText(value); setCopied(true); } })}</>;
}
export const Tooltip = ({ label, children }: { label: string; withArrow?: boolean; children: ReactNode }) => <span title={label}>{children}</span>;

export function Segmented({ value, onChange, data, label, disabled, style }: { value: string; onChange: (v: string) => void; data: (Option & { dot?: string })[]; label: string; disabled?: boolean; style?: CSSProperties }) {
  return (
    <div className="seg" role="group" aria-label={label} style={{ flexWrap: 'wrap', ...style }}>
      {data.map((o) => <button key={o.value} type="button" disabled={disabled} className="seg-item" aria-pressed={o.value === value} aria-selected={o.value === value} onClick={() => onChange(o.value)}>
        {o.dot && <span className="dot" style={{ background: o.dot }} />}{o.label}</button>)}
    </div>
  );
}
export const SegmentedControl = ({ transitionDuration: _t, size: _s, fullWidth: _f, data, ...p }: { value: string; onChange: (v: string) => void; data: (string | Option)[]; transitionDuration?: number; size?: string; fullWidth?: boolean; disabled?: boolean; style?: CSSProperties }) =>
  <Segmented label="View" {...p} data={options(data)} />;

export function Tabs({ value, onChange, children }: { value: string; onChange: (v: string) => void; children: ReactNode; keepMounted?: boolean }) {
  return (
    <div onClick={(e) => { const t = (e.target as Element).closest<HTMLElement>('[data-tab]'); if (t) onChange(t.dataset.tab!); }} data-value={value}>
      <style>{`[data-value="${value}"] > .tabs [data-tab="${value}"] { background: var(--active); color: var(--fg); }`}</style>
      {children}
    </div>
  );
}
Tabs.List = ({ children, mb }: { children: ReactNode; mb?: Size }) => <div className="tabs" role="tablist" style={{ marginBottom: sp(mb) }}>{children}</div>;
Tabs.Tab = ({ value, children }: { value: string; children: ReactNode }) => <button type="button" role="tab" className="tab" data-tab={value}>{children}</button>;

export const Disclosure = ({ title, children }: { title: string; children: ReactNode }) => <details className="disclosure"><summary>{title}</summary><div>{children}</div></details>;

export function Timeline({ active, children }: { active: number; children: ReactNode; bulletSize?: number; lineWidth?: number }) {
  return <ol className="timeline">{(Array.isArray(children) ? children : [children]).map((c, i) => <div key={i} style={{ display: 'contents' }} data-done={i <= active || undefined}>{c}</div>)}</ol>;
}
Timeline.Item = ({ bullet, title, children }: { bullet: ReactNode; title: ReactNode; children?: ReactNode }) => <li><span className="bullet">{bullet}</span><div>{title}{children}</div></li>;

// ---- toasts ----
type Toast = { id: number; text: string; error?: boolean };
let toasts: Toast[] = [];
let nextId = 0;
const listeners = new Set<() => void>();
const emit = (t: Toast[]) => { toasts = t; listeners.forEach((l) => l()); };
export function showToast(text: string, error?: boolean) {
  const id = ++nextId;
  emit([...toasts, { id, text, error }]);
  setTimeout(() => emit(toasts.filter((t) => t.id !== id)), error ? 7000 : 3500);
}
export function Toasts() {
  const list = useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l); }, () => toasts);
  return <div className="toasts">{list.map((t) => <div key={t.id} className={cx('toast', t.error && 'error')} role="status" style={t.error ? { borderColor: 'var(--danger)' } : undefined}>{t.text}</div>)}</div>;
}
