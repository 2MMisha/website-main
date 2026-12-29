// The buyer's tickets (token in the address) or the search for them.
import { useEffect, useRef, useState } from 'preact/hooks';
import QRCode from 'qrcode';
import { cancelMyOrder, findMyTickets, orderByToken, pdfUrl } from '../../lib/api';
import { AT_DOOR, WHATSAPP, type Lang } from '../../lib/config';
import { dateLong, dateTime, money, normPhone, seatText, timeRange, tr, validPhone, waLink } from '../../lib/format';
import type { FoundOrder, OrderView, TicketView } from '../../lib/types';
import { eventsText } from '../../i18n/events';
import { PhoneText } from './PhoneText';
import { phone, WalletCard } from './WalletCard';
import './events.css';

function Qr({ code, label }: { code: string; label: string }) {
  const [src, setSrc] = useState('');
  useEffect(() => {
    QRCode.toDataURL(code, { margin: 2, width: 560, errorCorrectionLevel: 'M', color: { dark: '#0a0a0a', light: '#ffffff' } }).then(setSrc, () => setSrc(''));
  }, [code]);
  return <div class="ev-qr">{src && <img src={src} alt={label} width="280" height="280" />}</div>;
}

const statusOf = (x: TicketView) => (x.status === 'cancelled' ? 'cancelled' : x.entered_at ? 'used' : x.paid || !x.amount ? 'paid' : 'unpaid');

export default function Tickets({ lang }: { lang: Lang }) {
  const t = eventsText[lang];
  // undefined: not read yet; '' : no token, show the search
  const [token, setToken] = useState<string>();
  useEffect(() => {
    const read = () => setToken(location.hash.slice(1));
    read();
    addEventListener('hashchange', read);
    return () => removeEventListener('hashchange', read);
  }, []);
  return (
    <main class="ev ev-tickets">
      <div class="wrap">
        <header class="ev-head">
          <h1 class="ev-h1">{t.myHeading}</h1>
          <a class="btn outline ev-btn" href={`/${lang}/events/`}>{t.allEvents}</a>
        </header>
        {token === undefined ? <p role="status">{t.loading}</p> : token ? <Order key={token} lang={lang} token={token} /> : <Find lang={lang} />}
      </div>
    </main>
  );
}

function Order({ lang, token }: { lang: Lang; token: string }) {
  const t = eventsText[lang];
  const [order, setOrder] = useState<OrderView | null>();
  const [failed, setFailed] = useState(false);
  const [asking, setAsking] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [cancelError, setCancelError] = useState('');
  const [saving, setSaving] = useState<TicketView | null>(null); // the ticket whose picture is open
  const lock = useRef(false);

  const load = async () => {
    try {
      setOrder(await orderByToken(token));
      setFailed(false);
    } catch {
      setFailed(true);
    }
  };
  useEffect(() => {
    load();
    const again = () => document.visibilityState === 'visible' && load();
    document.addEventListener('visibilitychange', again);
    return () => document.removeEventListener('visibilitychange', again);
  }, []);

  const retry = (
    <div class="ev-empty" role="alert">
      <p>{t.loadFailed}</p>
      <button type="button" class="btn ev-btn" onClick={load}>{t.retry}</button>
    </div>
  );
  if (order === undefined) return failed ? retry : <p role="status">{t.loading}</p>;
  if (order === null)
    return (
      <>
        <p class="ev-alert" role="alert">{t.noOrder}</p>
        <Find lang={lang} />
      </>
    );

  const { event } = order;
  const title = tr(event.title, lang);
  const payNote = tr(event.pay_note, lang) || t.payDefault;
  const active = order.status === 'active';
  const valid = order.tickets.filter((x) => x.status === 'valid');
  const link = () => `${location.origin}/${lang}/tickets/#${token}`;
  const sendToSelf = () => {
    let phone = '';
    try {
      phone = sessionStorage.getItem(`2m-phone-${token}`) ?? '';
    } catch {
      /* private mode */
    }
    window.open(waLink(phone, t.waText(title, link())), '_blank', 'noopener');
  };
  const cancel = async () => {
    if (lock.current) return;
    lock.current = true;
    setCancelling(true);
    setCancelError('');
    try {
      const res = await cancelMyOrder(token);
      if (!res.ok) setCancelError(t.cancelErrors[res.error]);
      setAsking(false);
      await load();
    } catch {
      setCancelError(t.cancelErrors.network);
    } finally {
      lock.current = false;
      setCancelling(false);
    }
  };

  return (
    <div class="ev-order-view">
      {failed && retry}
      <div class="ev-order-info">
        <div>
          <h2 class="ev-h3" dir="auto">{title}</h2>
          <p>
            {dateLong(event.starts_at, lang)}, {timeRange(event.starts_at, event.ends_at)}
            <br />
            <span dir="auto">{[tr(event.place, lang), tr(event.address, lang)].filter(Boolean).join(', ')}</span>
            <br />
            {t.orderNo} <bdi>{order.code}</bdi>, <bdi>{order.name}</bdi>
          </p>
          <p>
            <a class="ev-link" href={`/${lang}/events/${event.slug}/`}>{t.eventPage}</a>
          </p>
        </div>
        {event.status === 'cancelled' && (
          <p class="ev-alert">
            {t.eventCancelled} <a class="ev-link" href={waLink(WHATSAPP, `${title}, ${order.code}`)} target="_blank" rel="noopener">{t.writeUs}</a>
          </p>
        )}
        {!active && <p class="ev-alert">{t.orderCancelled}</p>}
        {active && event.status !== 'cancelled' && order.due > 0 && (
          <div class="ev-due">
            <b>{t.toPay(money(order.due))}</b>
            {order.pay_by && <p>{t.payWay[order.pay_by]}. {AT_DOOR.includes(order.pay_by) ? t.payAtDoor : t.payContact}</p>}
            {(!order.pay_by || payNote !== t.payDefault) && <p dir="auto"><PhoneText text={payNote} /></p>}
            <a class="ev-link" href={waLink(WHATSAPP, `${title}, ${order.code}`)} target="_blank" rel="noopener">{t.writeUs}</a>
          </div>
        )}
        {active && valid.length > 0 && (
          <div class="ev-actions">
            {valid.length > 1 && <a class="btn ev-btn" href={pdfUrl(token)} download>{t.pdfAll}</a>}
            <button type="button" class="btn outline ev-btn" onClick={sendToSelf}>{t.sendWa}</button>
          </div>
        )}
        {active && <p class="ev-hint">{t.showQr}</p>}
      </div>

      <ul class="ev-ticket-list">
        {order.tickets.map((x, i) => {
          const status = active ? statusOf(x) : 'cancelled';
          const usable = status === 'paid' || status === 'unpaid';
          const seat = seatText(x, lang);
          return (
            <li key={x.id} class={`ev-stub ev-ticket ev-ticket-${status}`}>
              <div class="ev-stub-part">
                <p class="ev-stub-sub">{t.ticketN(i + 1, order.tickets.length)}</p>
                <p class="ev-stub-title" dir="auto">{title}</p>
                <p class="ev-stub-sub">{dateTime(event.starts_at, lang)}</p>
              </div>
              <div class="ev-perf" />
              <div class="ev-stub-part ev-ticket-body">
                {usable ? <Qr code={x.code} label={`${t.code} ${x.short}`} /> : <p class="ev-stamp">{t[status]}</p>}
                <p class="ev-short">
                  <span class="ev-sr">{t.code} </span>
                  <bdi>{x.short}</bdi>
                </p>
                <p class="ev-ticket-type">
                  <b dir="auto">{tr(x.type_name, lang)}</b>
                  {seat && <span>{seat}</span>}
                  <span dir="auto">{order.name}</span>
                </p>
              </div>
              <div class="ev-perf" />
              <div class="ev-stub-part ev-ticket-foot">
                <span class={`ev-status ev-status-${status}`}>{t[status]}</span>
                <b>{status === 'unpaid' ? t.toPay(money(x.amount)) : x.amount ? money(x.amount) : t.free}</b>
                {usable && <a class="ev-pdf" href={pdfUrl(token, x.id)} download>{t.pdf}</a>}
                {usable && <button type="button" class="ev-pdf" onClick={() => setSaving(x)}>{t.toWallet[phone() ?? 'pc']}</button>}
              </div>
            </li>
          );
        })}
      </ul>

      {saving && (
        <WalletCard
          lang={lang}
          onClose={() => setSaving(null)}
          ticket={{
            code: saving.code, short: saving.short, title, when: dateTime(event.starts_at, lang), place: tr(event.place, lang),
            type: tr(saving.type_name, lang), seat: seatText(saving, lang),
          }}
        />
      )}

      <div class="ev-order-end">
        {order.can_cancel &&
          active &&
          (asking ? (
            <div class="ev-confirm" role="group" aria-label={t.cancel}>
              <p>{t.cancelAsk}</p>
              <button type="button" class="btn ev-btn ev-danger" disabled={cancelling} onClick={cancel}>{cancelling ? t.cancelling : t.cancelYes}</button>
              <button type="button" class="btn outline ev-btn" disabled={cancelling} onClick={() => setAsking(false)} ref={(el) => el?.focus()}>{t.cancelNo}</button>
            </div>
          ) : (
            <button type="button" class="ev-tool" onClick={() => setAsking(true)}>{t.cancel}</button>
          ))}
        <p class="ev-error" role="alert">{cancelError}</p>
        <a class="ev-tool" href={`/${lang}/tickets/`} onClick={(e) => { e.preventDefault(); location.hash = ''; }}>{t.other}</a>
      </div>
    </div>
  );
}

function Find({ lang }: { lang: Lang }) {
  const t = eventsText[lang];
  const [phone, setPhone] = useState('');
  const [kind, setKind] = useState<'tz' | 'passport'>('tz');
  const [doc, setDoc] = useState('');
  const [errors, setErrors] = useState<{ phone?: string; doc?: string; form?: string }>({});
  const [orders, setOrders] = useState<FoundOrder[]>();
  const [busy, setBusy] = useState(false);

  const submit = async (e: Event) => {
    e.preventDefault();
    if (busy) return;
    const number = doc.replace(/[\s-]/g, '').toUpperCase();
    const bad = {
      phone: validPhone(phone) ? undefined : t.errors.phone,
      // Searching takes any plausible number: a sale at the desk may hold one without a check digit.
      doc: /^[A-Z0-9]{5,20}$/.test(number) ? undefined : kind === 'tz' ? t.errors.tz : t.errors.passport,
    };
    setErrors(bad);
    setOrders(undefined);
    if (bad.phone || bad.doc) return;
    setBusy(true);
    try {
      const res = await findMyTickets(normPhone(phone), number);
      if (res.ok && res.orders.length) setOrders(res.orders);
      else setErrors({ form: !res.ok && res.error === 'rate' ? t.errors.rate : t.findNotFound });
    } catch {
      setErrors({ form: t.loadFailed });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div class="ev-find">
      <form onSubmit={submit} noValidate>
        <p>{t.findText}</p>
        <div class="field">
          <label for="ev-find-phone">{t.phone}</label>
          <input id="ev-find-phone" type="tel" inputMode="tel" autoComplete="tel" dir="ltr" value={phone} aria-invalid={!!errors.phone} onInput={(e) => setPhone(e.currentTarget.value)} />
          {errors.phone && <span class="ev-error">{errors.phone}</span>}
        </div>
        <fieldset class="ev-switch">
          <legend>{t.docKind}</legend>
          {(['tz', 'passport'] as const).map((k) => (
            <label key={k}>
              <input type="radio" name="kind" checked={kind === k} onChange={() => setKind(k)} />
              <span>{k === 'tz' ? t.docTz : t.docPassport}</span>
            </label>
          ))}
        </fieldset>
        <div class="field">
          <label for="ev-find-doc">{kind === 'tz' ? t.tzNumber : t.passportNumber}</label>
          <input id="ev-find-doc" autoComplete="off" dir="ltr" inputMode={kind === 'tz' ? 'numeric' : 'text'} maxLength={20} value={doc} aria-invalid={!!errors.doc} onInput={(e) => setDoc(e.currentTarget.value)} />
          {errors.doc && <span class="ev-error">{errors.doc}</span>}
        </div>
        <button type="submit" class="btn ev-btn" disabled={busy}>{busy ? t.finding : t.find}</button>
        <p class="ev-error" role="alert">{errors.form}</p>
      </form>
      {orders && (
        <div>
          <h2 class="ev-h3">{t.found}</h2>
          <ul class="ev-found">
            {orders.map((o) => (
              <li key={o.token}>
                <a href={`#${o.token}`} class={o.status === 'cancelled' ? 'ev-is-cancelled' : ''}>
                  <b dir="auto">{tr(o.title, lang)}</b>
                  <span>{dateTime(o.starts_at, lang)}</span>
                  <span>{t.orderNo} <bdi>{o.code}</bdi>. {t.ticketsCount(o.tickets)}</span>
                  <em>{o.status === 'cancelled' ? t.cancelled : o.due > 0 ? t.toPay(money(o.due)) : t.paid}</em>
                </a>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
