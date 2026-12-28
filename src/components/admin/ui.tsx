// Small shared pieces: toasts, confirm and choice dialogs, fields, buttons, loading, unsaved guard.
import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import { errText } from './lib';

// ---------- Messages ----------
type Toast = { id: number; text: string; bad: boolean };
let toasts: Toast[] = [];
let paintToasts = () => {};
let seq = 0;
export function toast(text: string, bad = false) {
  const id = ++seq;
  toasts = [...toasts.slice(-2), { id, text, bad }];
  paintToasts();
  setTimeout(() => { toasts = toasts.filter((t) => t.id !== id); paintToasts(); }, bad ? 9000 : 4000);
}
export const fail = (e: unknown) => toast(errText(e), true);

export function Toasts() {
  const [, set] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { paintToasts = () => set((n) => n + 1); return () => { paintToasts = () => {}; }; }, []);
  useEffect(() => {
    // A popover sits above open dialogs; showing it again keeps it on top.
    const el = box.current;
    if (!el?.showPopover) return;
    if (el.matches(':popover-open')) el.hidePopover();
    if (toasts.length) el.showPopover();
  });
  return (
    <div ref={box} popover="manual" class="ad-toasts" role="status" aria-live="polite">
      {toasts.map((t) => (
        <button type="button" key={t.id} class={t.bad ? 'ad-toast ad-toast-bad' : 'ad-toast'} onClick={() => { toasts = toasts.filter((x) => x !== t); paintToasts(); }}>{t.text}</button>
      ))}
    </div>
  );
}

// ---------- Dialogs ----------
export function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ComponentChildren; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current!;
    if (!d.open) d.showModal();
    return () => d.close();
  }, []);
  return (
    <dialog ref={ref} class={wide ? 'ad-modal ad-modal-wide' : 'ad-modal'} aria-label={title} onCancel={(e) => { e.preventDefault(); onClose(); }}>
      <header class="ad-modal-head">
        <h2>{title}</h2>
        <button type="button" class="ad-btn ad-btn-quiet" onClick={onClose}>Закрыть</button>
      </header>
      <div class="ad-modal-body">{children}</div>
    </dialog>
  );
}

interface Ask { title: string; text?: string; ok: string; danger?: boolean; done: (yes: boolean) => void }
let ask: Ask | null = null;
let paintAsk = () => {};
export function confirmBox(p: { title: string; text?: string; ok: string; danger?: boolean }): Promise<boolean> {
  ask?.done(false);
  return new Promise((done) => {
    ask = { ...p, done: (yes) => { ask = null; paintAsk(); done(yes); } };
    paintAsk();
  });
}
export function Confirmer() {
  const [, set] = useState(0);
  useEffect(() => { paintAsk = () => set((n) => n + 1); return () => { paintAsk = () => {}; }; }, []);
  const a = ask;
  if (!a) return null;
  return (
    <Modal title={a.title} onClose={() => a.done(false)}>
      {a.text && <p class="ad-pre">{a.text}</p>}
      <div class="ad-actions">
        <button type="button" class={a.danger ? 'ad-btn ad-btn-danger' : 'ad-btn ad-btn-main'} onClick={() => a.done(true)}>{a.ok}</button>
        <button type="button" class="ad-btn" onClick={() => a.done(false)}>Не надо</button>
      </div>
    </Modal>
  );
}

// ---------- Buttons and fields ----------
/** Shows progress while the promise runs, a message when it fails or (done) succeeds. */
export function Act({ run, done, children, kind = '', disabled, title }: { run: () => unknown; done?: string; children: ComponentChildren; kind?: 'main' | 'danger' | 'quiet' | ''; disabled?: boolean; title?: string }) {
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);
  return (
    <button type="button" class={`ad-btn${kind ? ` ad-btn-${kind}` : ''}`} disabled={disabled || busy} aria-busy={busy} title={title}
      onClick={async () => {
        if (lock.current) return;
        lock.current = true;
        setBusy(true);
        try {
          const r = await run();
          // `false` means the person changed their mind.
          if (done && r !== false) toast(done);
        } catch (e) {
          fail(e);
        }
        lock.current = false;
        if (alive.current) setBusy(false);
      }}>
      {busy ? <span class="ad-spin" aria-hidden="true" /> : null}
      {children}
    </button>
  );
}

export function Field({ label, error, hint, children, cls }: { label: string; error?: string; hint?: ComponentChildren; children: ComponentChildren; cls?: string }) {
  return (
    <div class={`ad-field ${cls ?? ''}${error ? ' ad-bad' : ''}`}>
      <label class="ad-label"><span>{label}</span>{children}</label>
      {hint && <p class="ad-hint">{hint}</p>}
      {error && <p class="ad-error" role="alert">{error}</p>}
    </div>
  );
}
export const val = (e: Event) => (e.currentTarget as HTMLInputElement).value;
export const checked = (e: Event) => (e.currentTarget as HTMLInputElement).checked;

export function Tabs<K extends string>({ tabs, value, onPick }: { tabs: [K, ComponentChildren][]; value: K; onPick: (k: K) => void }) {
  return (
    <div class="ad-tabs" role="tablist">
      {tabs.map(([k, label]) => (
        <button type="button" key={k} role="tab" aria-selected={k === value} class="ad-tab" onClick={() => onPick(k)}>{label}</button>
      ))}
    </div>
  );
}

// ---------- Loading ----------
/** keep = leave the old data on screen while the new one comes. */
export function useLoad<R>(load: () => Promise<R>, deps: unknown[], keep = false) {
  const [state, set] = useState<{ data?: R; error?: string }>({});
  const turn = useRef(0);
  const reload = useCallback(async () => {
    const mine = ++turn.current;
    try {
      const data = await load();
      if (mine === turn.current) set({ data });
    } catch (e) {
      if (mine === turn.current) set((s) => ({ data: s.data, error: errText(e) }));
    }
  }, deps);
  useEffect(() => { if (!keep) set({}); void reload(); return () => { turn.current++; }; }, [reload]);
  return { ...state, reload };
}
export function Loading({ state }: { state: { error?: string; reload: () => void } }) {
  return state.error ? (
    <div class="ad-note ad-note-bad" role="alert">
      <p>Не получилось загрузить: {state.error}</p>
      <button type="button" class="ad-btn" onClick={state.reload}>Повторить</button>
    </div>
  ) : (
    <p class="ad-loading"><span class="ad-spin" aria-hidden="true" /> Загрузка…</p>
  );
}

// ---------- Unsaved changes ----------
let dirty = false;
let released = false; // leaving on purpose: a late repaint must not arm the guard again
export const isDirty = () => dirty && !released;
export const clearDirty = () => { released = true; };
export const armGuard = () => { released = false; };
export function useGuard(on: boolean) {
  dirty = on;
  useEffect(() => { released = false; return () => { dirty = false; }; }, []);
  useEffect(() => {
    if (!on) return;
    const stop = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    addEventListener('beforeunload', stop);
    return () => removeEventListener('beforeunload', stop);
  }, [on]);
}
export const leaveQuestion = () => confirmBox({ title: 'Уйти без сохранения?', text: 'Изменения на этой странице не сохранены и пропадут.', ok: 'Уйти', danger: true });

export const go = (hash: string) => { location.hash = hash; };
