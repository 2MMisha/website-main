// One scan, one request, one answer on screen. Green only when the database said so.
import { useRef, useState } from 'preact/hooks';
import { scanTicket, takePayment } from '../../lib/api';
import type { PayMethod, ScanResult } from '../../lib/types';
import { feel, isOffline, load, save, within, type Feel } from './util';

export type GateView =
  | { k: 'busy'; paying: boolean }
  | { k: 'result'; code: string; res: ScanResult; note: boolean; message?: 'alreadyPaid' | 'orderCancelled' | 'orderNotFound' }
  | { k: 'noanswer'; code: string; paying: boolean }
  | { k: 'error'; code: string; detail: string };

export interface LogEntry { at: number; event: string; code: string; state: ScanResult['state'] | 'noanswer'; name: string; label: string }

const KEEP = 3_600_000;
const tone = (r: ScanResult): Feel => (r.state === 'ok' ? 'ok' : r.state === 'unpaid' ? 'warn' : 'bad');

export function useGate(event: string, sound: boolean, onChanged: () => void) {
  const [view, setView] = useState<GateView | null>(null);
  const [log, setLog] = useState<LogEntry[]>(() => load('st-log', []));
  const open = useRef(false); // a result or a request is on screen
  const turn = useRef(0);
  const live = useRef({ event, sound, onChanged });
  live.current = { event, sound, onChanged };

  const show = (v: GateView | null) => {
    open.current = v !== null;
    setView(v);
  };
  const remember = (code: string, state: LogEntry['state'], res?: ScanResult) => {
    const tk = res?.ticket;
    const entry: LogEntry = { at: Date.now(), event: live.current.event, code, state, name: res?.order?.name ?? '', label: tk?.short ?? (code.length <= 9 ? code : '') };
    setLog((old) => {
      const next = [entry, ...old].slice(0, 10);
      save('st-log', next);
      return next;
    });
  };
  // Every attempt has an id, kept until its answer comes (also over a reload). Sent again after
  // a lost answer, it is still the same attempt: the database lets a ticket in once.
  const attempts = () => Object.fromEntries(Object.entries(load<Record<string, { id: string; at: number }>>('st-attempts', {})).filter(([, x]) => Date.now() - x.at < KEEP));
  const attempt = (code: string): string => {
    const all = attempts();
    all[code] ??= { id: crypto.randomUUID(), at: Date.now() };
    save('st-attempts', all);
    return all[code].id;
  };
  const answered = (code: string) => {
    const all = attempts();
    delete all[code];
    save('st-attempts', all);
  };
  const land = (code: string, res: ScanResult, message?: Extract<GateView, { k: 'result' }>['message']) => {
    answered(code);
    show({ k: 'result', code, res, note: !!res.again, message });
    feel(tone(res), live.current.sound);
    remember(code, res.state, res);
    live.current.onChanged();
  };

  async function run<V>(code: string, paying: boolean, request: () => Promise<V>, done: (v: V) => void) {
    const mine = ++turn.current;
    show({ k: 'busy', paying });
    const promise = request();
    try {
      const v = await within(promise);
      if (turn.current === mine) done(v);
    } catch (e) {
      if (turn.current !== mine) return;
      if (!isOffline(e)) {
        show({ k: 'error', code, detail: String((e as Error)?.message ?? e).slice(0, 160) });
        feel('bad', live.current.sound);
        return;
      }
      show({ k: 'noanswer', code, paying });
      feel('bad', live.current.sound);
      remember(code, 'noanswer');
      // A slow answer that still arrives is a real one.
      promise.then((v) => turn.current === mine && done(v), () => {});
    }
  }

  const check = (code: string) => run(code, false, () => scanTicket(code, live.current.event, attempt(code)), (res) => land(code, res));

  /** tickets null = the rest of the order. The scanned ticket is let in with the payment. */
  const pay = (code: string, res: ScanResult, all: boolean, method: PayMethod) =>
    run(code, true, () => takePayment(res.order!.id, all ? null : [res.ticket!.id], method, res.ticket!.id, attempt(code)), (out) => {
      if (out.ok && out.scan) return land(code, out.scan);
      // Paid but not let in, or refused: ask the database what the ticket is now.
      const message = out.ok ? undefined : out.error === 'already_paid' ? 'alreadyPaid' : out.error === 'cancelled' ? 'orderCancelled' : 'orderNotFound';
      void run(code, false, () => scanTicket(code, live.current.event, attempt(code)), (r) => land(code, r, message));
    });

  const close = () => {
    turn.current++;
    show(null);
  };

  return { view, log, check, pay, close, isOpen: () => open.current };
}
export type Gate = ReturnType<typeof useGate>;
