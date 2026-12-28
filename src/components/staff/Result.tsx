// The full-screen answer: colour, a big symbol and words, readable at arm's length.
import { useEffect, useState } from 'preact/hooks';
import { dateTime, money, seatText, tr } from '../../lib/format';
import type { Lang } from '../../lib/config';
import type { ComponentChildren } from 'preact';
import { PaySheet } from './PaySheet';
import type { Texts } from './texts';
import type { Gate, GateView } from './useGate';

type Tone = 'ok' | 'warn' | 'bad' | 'wait';
const SYMBOL: Record<Tone, string> = { ok: '✓', warn: '₪', bad: '✕', wait: '…' };

function Screen(p: { tone: Tone; symbol?: string; title: string; children?: ComponentChildren; actions?: ComponentChildren; onTap?: () => void }) {
  return (
    <div class={`st-result st-${p.tone}`} role="alertdialog" aria-label={p.title} aria-live="assertive" onClick={p.onTap}>
      <div class="st-result-body">
        <div class="st-symbol" aria-hidden="true">{p.symbol ?? SYMBOL[p.tone]}</div>
        <h2>{p.title}</h2>
        {p.children}
      </div>
      {p.actions && <div class="st-actions">{p.actions}</div>}
    </div>
  );
}

export function Result({ gate, t, lang }: { gate: Gate; t: Texts; lang: Lang }) {
  const view = gate.view;
  if (!view) return null;
  return <Body key={view.k === 'result' ? `${view.code}${view.res.state}` : view.k} view={view} gate={gate} t={t} lang={lang} />;
}

function Body({ view, gate, t, lang }: { view: GateView; gate: Gate; t: Texts; lang: Lang }) {
  const [paying, setPaying] = useState<'one' | 'all' | null>(null);
  const passing = view.k === 'result' && view.res.state === 'ok';
  useEffect(() => {
    if (!passing) return;
    const timer = setTimeout(gate.close, 2200);
    return () => clearTimeout(timer);
  }, [passing]);

  const next = <button type="button" class="st-btn st-main" onClick={gate.close}>{t.next}</button>;

  if (view.k === 'busy') return <Screen tone="wait" title={view.paying ? t.paying : t.checking} />;

  if (view.k === 'noanswer')
    return (
      <Screen
        tone="bad"
        symbol="!"
        title={t.noAnswerTitle}
        actions={
          <>
            <button type="button" class="st-btn st-main" onClick={() => gate.check(view.code)}>{view.paying ? t.checkAgain : t.retry}</button>
            <button type="button" class="st-btn st-ghost" onClick={gate.close}>{t.close}</button>
          </>
        }
      >
        <p class="st-strong">{t.noAnswerText}</p>
        <p>{view.paying ? t.payNoAnswerText : t.noAnswerRepeat}</p>
      </Screen>
    );

  if (view.k === 'error')
    return (
      <Screen
        tone="bad"
        symbol="!"
        title={t.failedTitle}
        actions={
          <>
            <button type="button" class="st-btn st-main" onClick={() => gate.check(view.code)}>{t.retry}</button>
            <button type="button" class="st-btn st-ghost" onClick={gate.close}>{t.close}</button>
          </>
        }
      >
        <p class="st-strong">{t.serverError}</p>
        <p class="st-small" dir="ltr">{view.detail}</p>
      </Screen>
    );

  const { res, code } = view;
  const tk = res.ticket;
  const seat = tk ? seatText(tk, lang) : '';
  const who = (
    <>
      {res.order && <p class="st-name"><bdi>{res.order.name}</bdi></p>}
      {tk && <p class="st-type">{tr(tk.type_name, lang)}</p>}
      {seat && <p class="st-seat">{seat}</p>}
    </>
  );
  const message = view.message && <p class="st-strong">{t[view.message]}</p>;

  if (res.state === 'ok')
    return (
      <Screen tone="ok" title={view.note ? t.okNoteTitle : t.okTitle} onTap={gate.close}>
        {message}
        {who}
        {view.note && <p class="st-note">{t.okNote}</p>}
        <p class="st-small">{t.tapToContinue}</p>
      </Screen>
    );

  if (res.state === 'unpaid' && tk && res.order) {
    const due = res.order.due;
    const more = due > tk.amount;
    return (
      <Screen
        tone="warn"
        title={t.unpaidTitle}
        actions={
          paying ? (
            <PaySheet t={t} sum={paying === 'all' ? due : tk.amount} onBack={() => setPaying(null)} onPay={(m) => gate.pay(code, res, paying === 'all', m)} />
          ) : (
            <>
              <button type="button" class="st-btn st-main" onClick={() => setPaying('one')}>
                {t.payTicket} · {money(tk.amount)}
              </button>
              {more && (
                <button type="button" class="st-btn" onClick={() => setPaying('all')}>
                  <span>{t.payOrder} · {money(due)}</span>
                  <small>{t.orderSize(res.order.tickets)}</small>
                </button>
              )}
              <button type="button" class="st-btn st-ghost" onClick={gate.close}>{t.dontAdmit}</button>
            </>
          )
        }
      >
        {message}
        {!paying && (
          <>
            <p class="st-amount">{money(tk.amount)}</p>
            <p class="st-small">{t.toPayTicket}</p>
          </>
        )}
        {who}
      </Screen>
    );
  }

  const state = res.state === 'unpaid' ? 'not_found' : res.state; // unpaid always comes with a ticket
  return (
    <Screen
      tone="bad"
      title={state === 'used' ? t.usedTitle : state === 'cancelled' ? t.cancelledTitle : state === 'wrong_event' ? t.wrongEventTitle : t.notFoundTitle}
      actions={next}
    >
      {message}
      {state === 'used' && (
        <>
          {tk?.entered_at && <p class="st-strong">{t.usedAt(dateTime(tk.entered_at, lang))}</p>}
          {who}
          <p>{t.usedOnly}</p>
        </>
      )}
      {state === 'cancelled' && (
        <>
          <p class="st-strong">{t.cancelledText}</p>
          {who}
        </>
      )}
      {state === 'wrong_event' && (
        <>
          <p>{t.wrongEventText}</p>
          <p class="st-name"><bdi>{tr(res.event_title, lang)}</bdi></p>
          {who}
        </>
      )}
      {state === 'not_found' && (
        <>
          <p class="st-strong">{t.notFoundText}</p>
          <p class="st-mono" dir="ltr">{code.slice(0, 40)}</p>
        </>
      )}
    </Screen>
  );
}
