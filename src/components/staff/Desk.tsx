// Cash desk: find an order and take money for it, or sell at the desk.
import { useEffect, useRef, useState } from 'preact/hooks';
import { staffFindOrders, takePayment } from '../../lib/api';
import { SITE, type Lang } from '../../lib/config';
import { money, seatText, tr, waLink } from '../../lib/format';
import type { PayMethod, StaffEvent, StaffOrder, TicketView } from '../../lib/types';
import { PrintButton } from '../print/PrintButton';
import { SAMPLE } from '../print/sample';
import { NewSale } from './NewSale';
import { PaySheet } from './PaySheet';
import { TEXTS, type Texts } from './texts';
import type { Gate } from './useGate';
import { isOffline, within } from './util';

export function waTickets(o: { phone: string; lang: Lang; name: string; token: string }) {
  return waLink(o.phone, TEXTS[o.lang].waText(o.name, `${SITE}/${o.lang}/tickets/#${o.token}`));
}

export function Sheet({ title, children }: { title: string; children: preact.ComponentChildren }) {
  return (
    <div class="st-sheet" role="dialog" aria-modal="true" aria-label={title}>
      <div class="st-sheet-body">
        <p class="st-label">{title}</p>
        {children}
      </div>
    </div>
  );
}

interface Paying { order: StaffOrder; ticket: TicketView | null; sum: number }

export function Desk({ event, gate, t, lang, onChanged }: { event: StaffEvent; gate: Gate; t: Texts; lang: Lang; onChanged: () => void }) {
  const [mode, setMode] = useState<'find' | 'sale'>('find');
  const [q, setQ] = useState('');
  const [orders, setOrders] = useState<StaffOrder[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [paying, setPaying] = useState<Paying | null>(null);
  const [sale, setSale] = useState(0);
  const turn = useRef(0);
  const asked = useRef('');

  const search = async (text: string, keepNote = false) => {
    const query = text.trim();
    if (query.length < 2) return;
    const mine = ++turn.current;
    asked.current = query;
    setBusy(true);
    if (!keepNote) setNote(null);
    try {
      const found = await within(staffFindOrders(event.id, query));
      if (turn.current === mine) setOrders(found);
    } catch (e) {
      if (turn.current !== mine) return;
      setOrders(null);
      setNote({ ok: false, text: isOffline(e) ? t.searchNoAnswer : t.serverError });
    } finally {
      if (turn.current === mine) setBusy(false);
    }
  };
  // A ticket let in from the scanner changes what is shown here.
  useEffect(() => {
    if (!gate.view && asked.current && orders) void search(asked.current, true);
  }, [!gate.view]);

  const pay = async (p: Paying, method: PayMethod) => {
    setPaying(null);
    setBusy(true);
    setNote({ ok: true, text: t.paying });
    try {
      const r = await within(takePayment(p.order.id, p.ticket ? [p.ticket.id] : null, method));
      setNote(r.ok ? { ok: true, text: t.paidOk(money(r.amount)) } : { ok: false, text: r.error === 'already_paid' ? t.alreadyPaid : r.error === 'cancelled' ? t.orderCancelled : t.orderNotFound });
      onChanged();
      await search(asked.current, true);
    } catch (e) {
      // Old buttons go away: money is not taken twice on a stale screen.
      setOrders(null);
      setNote({ ok: false, text: isOffline(e) ? t.payUnknown : t.serverError });
      setBusy(false);
    }
  };

  const findPhone = (phone: string) => {
    setMode('find');
    setQ(phone);
    setOrders(null);
    void search(phone);
  };

  return (
    <div>
      <div class="st-seg" role="group">
        <button type="button" aria-pressed={mode === 'find'} onClick={() => setMode('find')}>{t.findOrder}</button>
        <button type="button" aria-pressed={mode === 'sale'} onClick={() => setMode('sale')}>{t.newSale}</button>
      </div>

      <div hidden={mode !== 'sale'}>
        <NewSale key={sale} event={event} gate={gate} t={t} lang={lang} onChanged={onChanged} onFind={findPhone} onAnother={() => setSale((n) => n + 1)} />
      </div>

      <div hidden={mode !== 'find'}>
        <form class="st-box" onSubmit={(e) => { e.preventDefault(); (document.activeElement as HTMLElement | null)?.blur(); void search(q); }}>
          <label class="st-label" for="st-q">{t.searchLabel}</label>
          <div class="st-row">
            <input id="st-q" class="st-input" type="search" enterkeyhint="search" autocomplete="off" value={q} onInput={(e) => setQ(e.currentTarget.value)} />
            <button type="submit" class="st-btn st-main st-auto" disabled={busy || q.trim().length < 2}>{t.search}</button>
          </div>
        </form>
        {note && <p class={`st-notice${note.ok ? '' : ' st-notice-bad'}`} role="status">{note.text}</p>}
        {busy && !note && <p class="st-center">{t.searching}</p>}
        {orders && !orders.length && <p class="st-center">{t.nothingFound}</p>}
        {!orders && !busy && <PrintButton token={SAMPLE} lang={lang} cls="st-btn" btn="st-btn" label={t.printTest} />}
        {orders?.map((o) => <Order key={o.id} o={o} t={t} lang={lang} busy={busy} onPay={setPaying} />)}
      </div>

      {paying && (
        <Sheet title={`${paying.order.name} · ${paying.order.code}`}>
          <PaySheet t={t} sum={paying.sum} onBack={() => setPaying(null)} onPay={(m) => void pay(paying, m)} />
        </Sheet>
      )}
    </div>
  );
}

function Order({ o, t, lang, busy, onPay }: { o: StaffOrder; t: Texts; lang: Lang; busy: boolean; onPay: (p: Paying) => void }) {
  const dead = o.status === 'cancelled';
  const unpaid = o.tickets.filter((x) => x.status === 'valid' && !x.paid);
  const valid = o.tickets.filter((x) => x.status === 'valid').length;
  return (
    <article class={`st-order${dead ? ' st-dead' : ''}`}>
      <header>
        <strong><bdi>{o.name}</bdi></strong>
        <bdi dir="ltr" class="st-mono">+{o.phone.replace(/^\+/, '')}</bdi>
        <span class="st-mono">{t.order} <bdi dir="ltr">{o.code}</bdi></span>
        {!dead && o.due > 0 && o.pay_by && <span>{t.wantsToPay(t.method[o.pay_by])}</span>}
        <span class={`st-badge ${dead ? 'st-bad' : o.due > 0 ? 'st-warn' : 'st-ok'}`}>{dead ? t.cancelled : o.due > 0 ? t.due(money(o.due)) : t.paid}</span>
      </header>
      <ul>
        {o.tickets.map((x) => {
          const off = dead || x.status === 'cancelled';
          return (
            <li key={x.id} class={off ? 'st-dead' : ''}>
              <span class="st-log-main">
                <strong>{tr(x.type_name, lang)}{seatText(x, lang) && ` · ${seatText(x, lang)}`}</strong>
                <span>
                  <bdi dir="ltr">{x.short}</bdi> · {off ? t.cancelled : x.paid ? t.paid : t.notPaid}
                  {x.entered_at && ` · ${t.wasIn}`}
                </span>
              </span>
              {!off && !x.paid && (
                <button type="button" class="st-mini st-mini-main" disabled={busy} onClick={() => onPay({ order: o, ticket: x, sum: x.amount })}>{t.pay(money(x.amount))}</button>
              )}
              {!off && valid > 1 && <PrintButton token={o.token} ticket={x.id} lang={lang} cls="st-mini" btn="st-btn" label={t.printOne} />}
            </li>
          );
        })}
      </ul>
      {!dead && unpaid.length > 1 && (
        <button type="button" class="st-btn st-main" disabled={busy} onClick={() => onPay({ order: o, ticket: null, sum: o.due })}>{t.payRest(money(o.due))}</button>
      )}
      {!dead && valid > 0 && <PrintButton token={o.token} count={valid} lang={lang} cls="st-btn" btn="st-btn" />}
      {!dead && <a class="st-btn st-wa" href={waTickets(o)} target="_blank" rel="noopener">{t.whatsapp}</a>}
    </article>
  );
}
