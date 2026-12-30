// A sale at the desk: places, buyer, money, then the QR of every ticket.
import { useEffect, useRef, useState } from 'preact/hooks';
import QRCode from 'qrcode';
import { checkPromo, orderByToken, staffCreateOrder, staffEvent, staffFindOrders } from '../../lib/api';
import { PAY_METHODS, type Lang } from '../../lib/config';
import { dateTime, money, normPhone, seatText, tr, validPhone, validTz } from '../../lib/format';
import { planSeats } from '../../lib/plan';
import { serverNow } from '../../lib/clock';
import { deskEvent, priceOrder, salePrice } from '../../lib/price';
import type { EventFull, OrderError, OrderView, PayMethod, StaffEvent, TicketType, TicketView } from '../../lib/types';
import { eventsText } from '../../i18n/events';
import { useNow } from '../events/data';
import { limitNotes, minus, moreHint, offText, openSales, Price, saleNames } from '../events/sale';
import PlanView from '../plan/PlanView';
import { PrintButton } from '../print/PrintButton';
import { Sheet, waTickets } from './Desk';
import type { Texts } from './texts';
import type { Gate } from './useGate';
import { isOffline, within } from './util';

type Pay = PayMethod | 'later';
type Promo = { code: string; percent: number | null; amount: number | null };
type Field = 'name' | 'phone' | 'email' | 'doc' | 'promo' | 'form';
const FIELD_OF: Partial<Record<OrderError, Field>> = { name: 'name', phone: 'phone', email: 'email', doc: 'doc', promo_invalid: 'promo', promo_expired: 'promo', promo_used: 'promo' };

interface Props { event: StaffEvent; gate: Gate; t: Texts; lang: Lang; onChanged: () => void; onFind: (phone: string) => void; onAnother: () => void }

export function NewSale({ event, gate, t, lang, onChanged, onFind, onAnother }: Props) {
  const [found, setFull] = useState<EventFull | null | 'failed'>(null);
  const [qty, setQty] = useState<Record<string, number>>({});
  const [seats, setSeats] = useState<string[]>([]);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [docKind, setDocKind] = useState<'tz' | 'passport'>('tz');
  const [doc, setDoc] = useState('');
  const [buyerLang, setBuyerLang] = useState<Lang>(lang);
  const [code, setCode] = useState('');
  const [promo, setPromo] = useState<Promo | null>(null);
  const [pay, setPay] = useState<Pay | null>(null);
  const [error, setError] = useState<{ at: Field; text: string; unknown?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [token, setToken] = useState('');
  const form = useRef<HTMLFormElement>(null);
  // The same order sent again carries the same id, so a lost answer never sells twice.
  const sent = useRef<{ body: string; id: string } | null>(null);
  // Draws the sums again the moment a sale ends or a price changes.
  const next = found && found !== 'failed' ? found.next_at : null;
  const clock = useNow(serverNow(), found && found !== 'failed' ? [next, ...(found.sales ?? []).map((s) => s.ends_at)] : undefined);
  const changed = !!next && Date.parse(next) <= clock;

  const load = async () => {
    try {
      const e = await within(staffEvent(event.slug), 10000);
      if (!e) return setFull('failed');
      setFull(e);
      const busyNow = new Set(e.seats.filter((s) => s.busy).map((s) => s.k));
      setSeats((old) => old.filter((k) => !busyNow.has(k)));
    } catch {
      setFull((old) => (old && old !== 'failed' ? old : 'failed'));
    }
  };
  useEffect(() => void load(), []);
  useEffect(() => {
    if (changed) void load();
  }, [changed]);
  useEffect(() => {
    if (error) form.current?.querySelector('.st-error')?.scrollIntoView({ block: 'center' });
  }, [error]);

  if (token) return <Done token={token} event={event} gate={gate} t={t} lang={lang} onAnother={onAnother} />;
  if (found === null) return <p class="st-center">{t.loadingEvent}</p>;
  if (found === 'failed')
    return (
      <div class="st-box">
        <p class="st-error">{t.loadFailed}</p>
        <button type="button" class="st-btn st-main" onClick={() => { setFull(null); void load(); }}>{t.retry}</button>
      </div>
    );
  const now = serverNow();
  const full = deskEvent(found);
  if (full.state === 'cancelled' || !full.types.length) return <p class="st-center">{t.saleClosed}</p>;

  const publicSeat = new Map(full.seats.map((s) => [s.k, s]));
  const typeById = new Map(full.types.map((x) => [x.id, x]));
  const entry = full.types.filter((x) => x.kind === 'entry');
  const seatTypes = full.types.filter((x) => x.kind === 'seat');
  const planned = full.plan ? planSeats(full.plan) : [];
  const chosen = planned.filter((s) => seats.includes(s.key));
  const typeOfSeat = (k: string) => typeById.get(publicSeat.get(k)?.t ?? '');
  const count = entry.reduce((n, x) => n + (qty[x.id] ?? 0), 0) + seats.length;
  // Priced in the database's order: entry tickets by event.types, then the seats as they are sent.
  const tickets = [
    ...entry.flatMap((x) => Array.from({ length: qty[x.id] ?? 0 }, () => ({ type: x.id, price: x.price }))),
    ...seats.map((k) => ({ type: typeOfSeat(k)?.id ?? '', price: typeOfSeat(k)?.price ?? 0 })),
  ];
  const priced = priceOrder(tickets, full.sales, promo, now);
  const { discount, total } = priced;
  const words = eventsText[lang];
  const hint = moreHint(tickets, full, promo, now, lang);
  const notes = limitNotes(tickets, priced, full, now, lang);
  const each = (type: TicketType) => <Price was={type.price} value={salePrice(type, full.sales, now)?.price ?? type.price} lang={lang} />;
  const nowPrice = (type: TicketType | undefined) => (type ? salePrice(type, full.sales, now)?.price ?? type.price : 0);
  /** A chosen seat: what it costs in this order. */
  const seatPrice = (key: string) => priced.lines[tickets.length - seats.length + seats.indexOf(key)]!;
  const free = count > 0 && total === 0;

  const tooMany = () => setError({ at: 'form', text: t.tooMany(full.max_per_order) });
  const add = (type: TicketType, d: number) => {
    const now = qty[type.id] ?? 0;
    if (d > 0 && count >= full.max_per_order) return tooMany();
    if (d > 0 && type.left !== null && type.left < 50 && now >= type.left) return;
    setError(null);
    setQty({ ...qty, [type.id]: Math.max(0, now + d) });
  };
  const toggleSeat = (key: string) => {
    if (!seats.includes(key) && count >= full.max_per_order) return tooMany();
    setError(null);
    setSeats(seats.includes(key) ? seats.filter((k) => k !== key) : [...seats, key]);
  };
  const zoneTypes = (zone: string) => entry.filter((x) => x.zone === zone);
  const pickedZones: Record<string, number> = {};
  for (const x of entry) if (x.zone && qty[x.id]) pickedZones[x.zone] = (pickedZones[x.zone] ?? 0) + qty[x.id]!;

  const applyPromo = async (): Promise<void> => {
    if (!code.trim()) return setPromo(null);
    setBusy(true);
    setError(null);
    try {
      const r = await within(checkPromo(full.id, code.trim()));
      if (r.ok) setPromo(r);
      else {
        setPromo(null);
        setError({ at: 'promo', text: t.orderError[r.error] });
      }
    } catch (e) {
      setError({ at: 'promo', text: isOffline(e) ? t.noConnection : t.serverError });
    } finally {
      setBusy(false);
    }
  };

  const check = (): { at: Field; text: string } | null => {
    if (!count) return { at: 'form', text: t.chooseSomething };
    if (!name.trim()) return { at: 'name', text: t.orderError.name };
    if (!validPhone(phone)) return { at: 'phone', text: t.orderError.phone };
    if (email.trim() && !/^\S+@\S+\.\S+$/.test(email.trim())) return { at: 'email', text: t.orderError.email };
    // Phone and document together are how the buyer finds lost tickets on the site, so a sale needs both.
    if (!doc.trim()) return { at: 'doc', text: t.docNeeded };
    if (docKind === 'tz' ? !validTz(doc) : !/^[A-Za-z0-9]{5,20}$/.test(doc.replace(/[\s-]/g, ''))) return { at: 'doc', text: t.orderError.doc };
    if (!free && !pay) return { at: 'form', text: t.choosePay };
    return null;
  };

  const submit = async (e: Event) => {
    e.preventDefault();
    if (busy) return;
    const wrong = check();
    setError(wrong);
    if (wrong) return;
    // A typed code the total does not show yet: apply it, let the cashier see the new sum.
    if (code.trim() && promo?.code.toUpperCase() !== code.trim().toUpperCase()) return applyPromo();
    if (!free && pay !== 'later') return setConfirming(true);
    void create();
  };

  const create = async () => {
    setConfirming(false);
    setBusy(true);
    setError(null);
    const payload: Parameters<typeof staffCreateOrder>[0] = {
      event: full.id,
      lang: buyerLang,
      name: name.trim(),
      phone: normPhone(phone),
      email: email.trim(),
      doc_kind: docKind,
      doc: doc.trim(),
      ...(promo && priced.by !== 'sale' ? { promo: promo.code } : {}),
      items: entry.filter((x) => qty[x.id]).map((x) => ({ type: x.id, qty: qty[x.id]! })),
      seats,
      expect: total,
      pay: free || pay === 'later' ? null : pay,
    };
    const body = JSON.stringify(payload);
    if (sent.current?.body !== body) sent.current = { body, id: crypto.randomUUID() };
    try {
      const r = await within(staffCreateOrder({ ...payload, request: sent.current.id }), 12000);
      if (r.ok) {
        sent.current = null;
        setToken(r.token);
        onChanged();
        return;
      }
      setError({ at: FIELD_OF[r.error] ?? 'form', text: t.orderError[r.error] ?? t.serverError });
      if (['seat_taken', 'no_places', 'price_changed', 'closed'].includes(r.error)) await load();
      if (FIELD_OF[r.error] === 'promo') setPromo(null);
    } catch (err) {
      setError(isOffline(err) ? { at: 'form', text: t.createUnknown, unknown: true } : { at: 'form', text: t.serverError });
    } finally {
      setBusy(false);
    }
  };

  const problem = (at: Field) => error?.at === at && <p class="st-error" role="alert">{error.text}</p>;

  return (
    <form ref={form} onSubmit={submit} noValidate>
      {full.types.some((x) => x.door) && <p class="st-notice">{t.doorNow}</p>}
      {next && !changed && <p class="st-help">{t.priceNext(dateTime(next, lang))}</p>}
      {full.plan && (seatTypes.length > 0 || entry.some((x) => x.zone)) && (
        <div class="st-box">
          <p class="st-label">{seatTypes.length ? t.seatsOnPlan : t.tickets}</p>
          <ul class="st-legend">
            {seatTypes.map((x) => (
              <li key={x.id}><i style={{ background: x.color }} />{tr(x.name, lang)} · {each(x)}</li>
            ))}
          </ul>
          <div class="st-plan">
            <PlanView
              plan={full.plan}
              lang={lang}
              height="min(46vh, 340px)"
              seatState={(s) => (seats.includes(s.key) ? 'picked' : (publicSeat.get(s.key)?.busy ?? true) ? 'busy' : 'free')}
              onSeat={(s) => toggleSeat(s.key)}
              onZone={(z) => {
                const [first] = zoneTypes(z);
                if (first) add(first, 1);
              }}
              zoneNote={(z) => (zoneTypes(z)[0] ? money(nowPrice(zoneTypes(z)[0])) : undefined)}
              pickedZones={pickedZones}
            />
          </div>
          {chosen.length > 0 && (
            <>
              <p class="st-label">{t.chosenSeats}</p>
              <ul class="st-chips">
                {chosen.map((s) => (
                  <li key={s.key}>
                    <button type="button" onClick={() => toggleSeat(s.key)}>{seatText(s, lang)} · <Price was={seatPrice(s.key).price} value={seatPrice(s.key).amount} lang={lang} /> ✕</button>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}

      {entry.length > 0 && (
        <div class="st-box">
          <p class="st-label">{full.plan ? t.standingQty : t.tickets}</p>
          {entry.map((x) => (
            <div class="st-qty" key={x.id}>
              <span class="st-log-main">
                <strong>{tr(x.name, lang)}</strong>
                <span>{each(x)}{x.left !== null && ` · ${t.left(x.left)}`}</span>
              </span>
              <button type="button" aria-label={`− ${tr(x.name, lang)}`} disabled={!qty[x.id]} onClick={() => add(x, -1)}>−</button>
              <output>{qty[x.id] ?? 0}</output>
              <button type="button" aria-label={`+ ${tr(x.name, lang)}`} disabled={x.left === 0} onClick={() => add(x, 1)}>+</button>
            </div>
          ))}
        </div>
      )}

      <div class="st-box">
        <p class="st-label">{t.buyer}</p>
        <label class="st-label" for="st-n">{t.name}</label>
        <input id="st-n" class="st-input" autocomplete="off" value={name} onInput={(e) => setName(e.currentTarget.value)} />
        {problem('name')}
        <label class="st-label" for="st-p">{t.phone}</label>
        <input id="st-p" class="st-input" type="tel" inputMode="tel" dir="ltr" autocomplete="off" value={phone} onInput={(e) => setPhone(e.currentTarget.value)} />
        {problem('phone')}
        <label class="st-label" for="st-e">{t.emailOpt}</label>
        <input id="st-e" class="st-input" type="email" dir="ltr" autocomplete="off" value={email} onInput={(e) => setEmail(e.currentTarget.value)} />
        {problem('email')}
        <label class="st-label" for="st-d">{docKind === 'tz' ? t.docTz : t.docPassport}</label>
        <div class="st-row">
          <input id="st-d" class="st-input" dir="ltr" inputMode={docKind === 'tz' ? 'numeric' : 'text'} autocomplete="off" value={doc} onInput={(e) => setDoc(e.currentTarget.value)} />
          <select class="st-input st-auto" aria-label={t.docType} value={docKind} onChange={(e) => setDocKind(e.currentTarget.value as 'tz' | 'passport')}>
            <option value="tz">{t.docTz}</option>
            <option value="passport">{t.docPassport}</option>
          </select>
        </div>
        {problem('doc')}
        <p class="st-label">{t.buyerLang}</p>
        <div class="st-seg">
          {(['he', 'ru', 'en'] as const).map((l) => (
            <button type="button" key={l} aria-pressed={buyerLang === l} onClick={() => setBuyerLang(l)}>{{ he: 'עברית', ru: 'Русский', en: 'English' }[l]}</button>
          ))}
        </div>
        <label class="st-label" for="st-promo">{t.promo}</label>
        <div class="st-row">
          <input id="st-promo" class="st-input" dir="ltr" autocomplete="off" autocapitalize="characters" value={code} onInput={(e) => { setCode(e.currentTarget.value.toUpperCase()); setPromo(null); }} />
          <button type="button" class="st-btn st-auto" disabled={busy || !code.trim()} onClick={() => void applyPromo()}>{t.apply}</button>
        </div>
        {promo && priced.by === 'sale' && <p class="st-help" role="status">{words.saleBetter}</p>}
        {problem('promo')}
      </div>

      <div class="st-box">
        {openSales(full, now).map((s) => (
          <p class="st-help" key={s.id}><bdi>{tr(s.name, lang) || words.saleWord}</bdi>: {offText(s, words)}{s.min_qty > 1 && `, ${words.saleFrom(s.min_qty)}`}</p>
        ))}
        {hint && <p class="st-help">{hint}</p>}
        {notes.map((n) => <p class="st-help" key={n}>{n}</p>)}
        {discount > 0 && (
          <>
            {!!full.sales?.length && <p class="st-line"><span>{words.subtotal}</span><b>{money(priced.subtotal)}</b></p>}
            <p class="st-line"><span>{priced.by === 'sale' ? <bdi>{saleNames(priced, full.sales, lang)}</bdi> : t.discount}</span><b>{minus(discount)}</b></p>
          </>
        )}
        <p class="st-line st-total"><span>{t.total} · {count}</span><b>{money(total)}</b></p>
        {!free && (
          <>
            <p class="st-label">{t.payHow}</p>
            <div class="st-grid2">
              {([...PAY_METHODS, 'later'] as Pay[]).map((m) => (
                <button type="button" key={m} class={`st-btn st-choice${m === 'later' ? ' st-wide' : ''}`} aria-pressed={pay === m} onClick={() => { setPay(m); setError(null); }}>
                  {m === 'later' ? t.payLater : t.method[m]}
                </button>
              ))}
            </div>
          </>
        )}
        {problem('form')}
        {error?.unknown && <button type="button" class="st-btn" onClick={() => onFind(normPhone(phone))}>{t.checkOrder}</button>}
        <button type="submit" class="st-btn st-main" disabled={busy}>{busy ? t.creating : t.createOrder}</button>
      </div>

      {confirming && pay && pay !== 'later' && (
        <Sheet title={name}>
          <p class="st-pay-sum">{money(total)}</p>
          <p class="st-question">{t.confirmQuestion}</p>
          <button type="button" class="st-btn st-main st-confirm" onClick={() => void create()}>{t.confirmPay(money(total), t.method[pay])}</button>
          <button type="button" class="st-btn st-ghost" onClick={() => setConfirming(false)}>{t.back}</button>
        </Sheet>
      )}
    </form>
  );
}

function Qr({ code }: { code: string }) {
  const [src, setSrc] = useState('');
  useEffect(() => void QRCode.toDataURL(code, { margin: 2, width: 560, errorCorrectionLevel: 'M' }).then(setSrc), [code]);
  return src ? <img class="st-qr" src={src} alt="QR" width="280" height="280" /> : <div class="st-qr" />;
}

function Done({ token, event, gate, t, lang, onAnother }: { token: string; event: StaffEvent; gate: Gate; t: Texts; lang: Lang; onAnother: () => void }) {
  const [order, setOrder] = useState<OrderView | null>(null);
  const [failed, setFailed] = useState(false);
  const [phone, setPhone] = useState('');
  const load = async () => {
    try {
      const o = await within(orderByToken(token), 10000);
      if (!o) throw new Error('missing');
      setOrder(o);
      setFailed(false);
      // The buyer's view has no phone; the desk's search does.
      const found = await within(staffFindOrders(event.id, o.code));
      setPhone(found.find((x) => x.token === token)?.phone ?? '');
    } catch {
      setFailed(true);
    }
  };
  useEffect(() => {
    if (!gate.view) void load();
  }, [!gate.view]);

  return (
    <div>
      <p class="st-notice">{t.done}{order && <> · <bdi dir="ltr">{order.code}</bdi></>}</p>
      {!order && !failed && <p class="st-center">{t.loading}</p>}
      {!order && failed && (
        <div class="st-box">
          <p class="st-error">{t.ticketsFailed}</p>
          <button type="button" class="st-btn" onClick={() => void load()}>{t.retry}</button>
        </div>
      )}
      {order && (
        <>
          <PrintButton token={token} count={order.tickets.length} lang={lang} cls="st-btn st-main" btn="st-btn" />
          <a class="st-btn st-wa" href={waTickets({ phone, lang: order.lang, name: order.name, token })} target="_blank" rel="noopener">{t.whatsapp}</a>
          {order.tickets.map((x: TicketView) => (
            <article class="st-ticket" key={x.id}>
              <Qr code={x.code} />
              <p class="st-ticket-name"><bdi>{order.name}</bdi></p>
              <p>{tr(x.type_name, lang)}{seatText(x, lang) && ` · ${seatText(x, lang)}`}</p>
              <p class="st-mono"><bdi dir="ltr">{x.short}</bdi> · {x.paid ? t.paid : `${t.notPaid} · ${money(x.amount)}`}</p>
              {x.paid && !x.entered_at && <button type="button" class="st-btn st-dark" onClick={() => void gate.check(x.code)}>{t.admitNow}</button>}
              {x.entered_at && <p class="st-ticket-name">✓ {t.wasIn}</p>}
            </article>
          ))}
        </>
      )}
      <button type="button" class="st-btn st-main" onClick={onAnother}>{t.anotherSale}</button>
    </div>
  );
}
