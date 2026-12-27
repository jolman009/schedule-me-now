import { createContext, ReactNode, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { ApiError, downloadFile, GapWithLabel } from '../api';
import { hours } from '../time';

// ---------- toasts ----------
type ToastKind = 'success' | 'error' | 'warning';
interface Toast { id: number; kind: ToastKind; text: string }
interface UiCtx {
  toast: (kind: ToastKind, text: string) => void;
  /** Ask the user to confirm a change that would create the given gaps. */
  confirmGaps: (gaps: GapWithLabel[], blocked: boolean) => Promise<boolean>;
}
const Ctx = createContext<UiCtx>(null!);
export const useUi = () => useContext(Ctx);

export function UiProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [gapPrompt, setGapPrompt] = useState<{ gaps: GapWithLabel[]; blocked: boolean; resolve: (v: boolean) => void } | null>(null);

  const toast = useCallback((kind: ToastKind, text: string) => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t, { id, kind, text }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === 'error' ? 8000 : 5000);
  }, []);

  const confirmGaps = useCallback(
    (gaps: GapWithLabel[], blocked: boolean) => new Promise<boolean>((resolve) => setGapPrompt({ gaps, blocked, resolve })),
    [],
  );

  return (
    <Ctx.Provider value={{ toast, confirmGaps }}>
      {children}
      {gapPrompt && (
        <Modal
          title={gapPrompt.blocked ? 'Change blocked: it would leave the site unattended' : 'Warning: this change creates a coverage GAP'}
          onClose={() => {
            gapPrompt.resolve(false);
            setGapPrompt(null);
          }}
        >
          <div className="gap-alert" role="alert">
            <span className="gap-word">GAP</span> No one would be on site:
            <ul>
              {gapPrompt.gaps.map((g) => (
                <li key={g.start}>
                  {g.label.replace(/^GAP /, '')} ({hours(g.minutes)})
                </li>
              ))}
            </ul>
          </div>
          <div className="row" style={{ marginTop: 12 }}>
            {!gapPrompt.blocked && (
              <button
                className="danger"
                onClick={() => {
                  gapPrompt.resolve(true);
                  setGapPrompt(null);
                }}
              >
                Create gap anyway
              </button>
            )}
            <button
              className="secondary"
              autoFocus
              onClick={() => {
                gapPrompt.resolve(false);
                setGapPrompt(null);
              }}
            >
              {gapPrompt.blocked ? 'OK' : 'Cancel'}
            </button>
          </div>
        </Modal>
      )}
      <div className="toasts" aria-live="polite" role="status">
        {toasts.map((t) => (
          <div key={t.id} className={`toast ${t.kind}`}>
            {t.text}
          </div>
        ))}
      </div>
    </Ctx.Provider>
  );
}

/**
 * Run a mutation; if the server says it would create a gap, show the gap and
 * re-run with force=true when the supervisor confirms. Returns null if cancelled.
 */
export function useGapGuard() {
  const { confirmGaps, toast } = useUi();
  return useCallback(
    async <T,>(run: (force: boolean) => Promise<T>): Promise<T | null> => {
      try {
        return await run(false);
      } catch (e) {
        if (e instanceof ApiError && e.status === 409 && e.body.gaps) {
          const blocked = e.body.code === 'GAP_BLOCKED';
          const ok = await confirmGaps(e.body.gaps, blocked);
          if (!ok || blocked) return null;
          const r = await run(true);
          toast('warning', `Saved — site now has a GAP: ${e.body.gaps.map((g) => g.label.replace(/^GAP /, '')).join('; ')}`);
          return r;
        }
        throw e;
      }
    },
    [confirmGaps, toast],
  );
}

// ---------- modal (native <dialog>: focus trap + Esc for free) ----------
export function Modal({ title, onClose, className, children }: { title: string; onClose: () => void; className?: string; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current!;
    if (!d.open) d.showModal();
    const onCancel = (e: Event) => {
      e.preventDefault();
      onClose();
    };
    d.addEventListener('cancel', onCancel);
    return () => d.removeEventListener('cancel', onCancel);
  }, [onClose]);
  const titleId = `dlg-${title.replace(/\W+/g, '-')}`;
  return (
    <dialog ref={ref} className={className} aria-labelledby={titleId}>
      <div className="dialog-body">
        <div className="dialog-head">
          <h2 id={titleId} style={{ marginTop: 0 }}>{title}</h2>
          <button className="secondary small" onClick={onClose} aria-label="Close dialog">✕</button>
        </div>
        {children}
      </div>
    </dialog>
  );
}

export function errorText(e: unknown) {
  if (e instanceof ApiError) return e.message;
  return e instanceof Error ? e.message : 'Something went wrong';
}

/**
 * A button that downloads a file from the API (see downloadFile). Looks like the old
 * export links, shows "Downloading…" while it works, and toasts if it fails.
 */
export function DownloadButton({ path, params, className = 'secondary', title, children }: {
  path: string;
  params: Record<string, string>;
  className?: string;
  title?: string;
  children: ReactNode;
}) {
  const { toast } = useUi();
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      className={className}
      title={title}
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        try {
          await downloadFile(path, params);
        } catch (e) {
          toast('error', `Download failed: ${errorText(e)}`);
        } finally {
          setBusy(false);
        }
      }}
    >
      {busy ? 'Downloading…' : children}
    </button>
  );
}

// ---------- export menu ----------
export interface ExportOption {
  label: string;
  /** A short note under the label, e.g. what the file opens in. */
  hint?: string;
  path: string;
  params: Record<string, string>;
}

/**
 * One "Export" button that opens a short list of file types.
 * Keyboard: Enter/Space/ArrowDown opens it, arrow keys move, Escape closes and returns focus.
 * A click anywhere else closes it.
 */
export function ExportMenu({ options, label = 'Export' }: { options: ExportOption[]; label?: string }) {
  const { toast } = useUi();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const items = useRef<(HTMLButtonElement | null)[]>([]);
  const id = useRef(`export-menu-${Math.random().toString(36).slice(2, 8)}`).current;

  useEffect(() => {
    if (!open) return;
    items.current[0]?.focus();
    const away = (e: PointerEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, [open]);

  const close = (focusButton = true) => {
    setOpen(false);
    if (focusButton) btn.current?.focus();
  };

  const run = async (o: ExportOption) => {
    close();
    setBusy(o.label);
    try {
      await downloadFile(o.path, o.params);
    } catch (e) {
      toast('error', `Download failed: ${errorText(e)}`);
    } finally {
      setBusy(null);
    }
  };

  const onMenuKey = (e: React.KeyboardEvent) => {
    const list = items.current.filter(Boolean) as HTMLButtonElement[];
    const i = list.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === 'Escape') { e.preventDefault(); close(); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); list[(i + 1) % list.length]?.focus(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); list[(i - 1 + list.length) % list.length]?.focus(); }
    else if (e.key === 'Home') { e.preventDefault(); list[0]?.focus(); }
    else if (e.key === 'End') { e.preventDefault(); list[list.length - 1]?.focus(); }
    else if (e.key === 'Tab') close(false);
  };

  return (
    <div className="menu-wrap" ref={wrap}>
      <button
        ref={btn}
        type="button"
        className="secondary"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={id}
        disabled={!!busy}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => { if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); } }}
      >
        {busy ? 'Downloading…' : label}
        <svg aria-hidden="true" width="14" height="14" viewBox="0 0 14 14"><path d="M3 5l4 4 4-4" stroke="currentColor" strokeWidth="2" fill="none" strokeLinecap="round" /></svg>
      </button>
      {open && (
        <div className="menu-list" role="menu" id={id} aria-label={label} onKeyDown={onMenuKey}>
          {options.map((o, i) => (
            <button
              key={o.label}
              ref={(el) => { items.current[i] = el; }}
              type="button"
              role="menuitem"
              tabIndex={-1}
              onClick={() => void run(o)}
            >
              <span>{o.label}</span>
              {o.hint && <span className="menu-hint">{o.hint}</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
