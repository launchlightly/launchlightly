import { createContext, ReactNode, useCallback, useContext, useEffect, useState } from 'react';

const VAR_COLORS = ['#0f766e', '#7c3aed', '#c2410c', '#2563eb', '#be185d', '#4d7c0f', '#a16207', '#0e7490'];
export const varColor = (i: number) => VAR_COLORS[i % VAR_COLORS.length];

export function VarBadge({ i }: { i: number }) {
  return <span className="badge-var" style={{ background: varColor(i) }}>{i + 1}</span>;
}

export function Switch({ on, onChange, disabled, label }: { on: boolean; onChange: (v: boolean) => void; disabled?: boolean; label: string }) {
  return <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled}
    className={`switch ${on ? 'on' : ''}`} onClick={(e) => { e.stopPropagation(); onChange(!on); }} />;
}

export function Modal({ title, children, onClose, wide }: { title: string; children: ReactNode; onClose: () => void; wide?: boolean }) {
  useEffect(() => {
    const h = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [onClose]);
  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`modal ${wide ? 'wide' : ''}`} role="dialog" aria-modal="true" aria-label={title}>
        <h2>{title}</h2>
        {children}
      </div>
    </div>
  );
}

type Toast = { text: string; error?: boolean } | null;
const ToastCtx = createContext<(text: string, error?: boolean) => void>(() => {});
export const useToast = () => useContext(ToastCtx);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState<Toast>(null);
  const show = useCallback((text: string, error?: boolean) => {
    setToast({ text, error });
    setTimeout(() => setToast((t) => (t?.text === text ? null : t)), error ? 6000 : 3000);
  }, []);
  return (
    <ToastCtx.Provider value={show}>
      {children}
      {toast && <div className={`toast ${toast.error ? 'error' : ''}`} role="status">{toast.text}</div>}
    </ToastCtx.Provider>
  );
}

export function CopyBox({ value, secret }: { value: string; secret?: boolean }) {
  const toast = useToast();
  return (
    <div className="keybox">
      <code>{value}</code>
      <button className="ghost" onClick={() => { navigator.clipboard.writeText(value); toast(secret ? 'Key copied. Store it somewhere safe.' : 'Copied'); }}>Copy</button>
    </div>
  );
}

/** Comma or newline separated list <-> array of strings. */
export function ListInput({ value, onChange, placeholder, rows = 2 }: { value: string[]; onChange: (v: string[]) => void; placeholder?: string; rows?: number }) {
  const [text, setText] = useState(value.join(', '));
  useEffect(() => { setText((t) => (split(t).join('|') === value.join('|') ? t : value.join(', '))); }, [value]);
  return <textarea rows={rows} value={text} placeholder={placeholder}
    onChange={(e) => { setText(e.target.value); onChange(split(e.target.value)); }} />;
}
const split = (s: string) => s.split(/[\n,]/).map((x) => x.trim()).filter(Boolean);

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
