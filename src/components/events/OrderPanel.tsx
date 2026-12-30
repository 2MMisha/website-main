// Ordering: choose places, give the details, done. The order is shown as a ticket stub.
import { PhoneText } from './PhoneText';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { checkPromo, createOrder } from '../../lib/api';
import { AT_DOOR, PAY_METHODS, type Lang } from '../../lib/config';
import { money, normPhone, seatText, tr, validPhone, validTz, dateTime } from '../../lib/format';
import { serverNow } from '../../lib/clock';
import { priceOrder, salePrice } from '../../lib/price';
import { planSeats } from '../../lib/plan';
import type { EventFull, NewOrder, OrderError, PayMethod, PlanSeat, PublicSale, TicketType } from '../../lib/types';
import { eventsText } from '../../i18n/events';
import PlanView from '../plan/PlanView';
import { stateAt } from './data';
import { limitNotes, minus, moreHint, Price, saleNames } from './sale';

type Field = 'name' | 'phone' | 'email' | 'doc' | 'pay' | 'consent';
type Promo = { code: string; percent: number | null; amount: number | null };
type FormError =
  | { code: 'seat_taken'; seats: string }
  | { code: 'empty' | 'too_many' | 'no_places' | 'closed' | 'price_changed' | 'sale_over' | 'too_many_unpaid' | 'rate' | 'network' };

const emptyForm = { name: '', phone: '', email: '', docKind: 'tz' as 'tz' | 'passport', doc: '', promo: '', pay: '' as PayMethod | '', consent: false };

interface Props {
  lang: Lang;
  event: EventFull;
  open: boolean;
  onClose: () => void;
  reload: () => Promise<EventFull | null>;
}

export default function OrderPanel({ lang, event, open, onClose, reload }: Props) {
  const t = eventsText[lang];
  const dialog = useRef<HTMLDialogElement>(null);
  const [step, setStep] = useState<'choose' | 'details' | 'done'>('choose');
  const [picked, setPicked] = useState<string[]>([]);
  const [qty, setQty] = useState<Record<string, number>>({});
  const [form, setForm] = useState(emptyForm);
  const [errors, setErrors] = useState<Partial<Record<Field, string>>>({});
  const [promo, setPromo] = useState<Promo | null>(null);
  const [promoError, setPromoError] = useState('');
  const [promoBusy, setPromoBusy] = useState(false);
  const [formError, setFormError] = useState<FormError | null>(null);
  const [sending, setSending] = useState(false);
  const [token, setToken] = useState('');
  const lock = useRef(false);
  const attempt = useRef({ body: '', id: '' });
  const top = useRef<HTMLHeadingElement>(null);

  const planSeatMap = useMemo(() => new Map((event.plan ? planSeats(event.plan) : []).map((s) => [s.key, s])), [event.plan]);
  const publicSeats = useMemo(() => new Map(event.seats.map((s) => [s.k, s])), [event.seats]);
  const types = useMemo(() => new Map(event.types.map((x) => [x.id, x])), [event.types]);
  const entryTypes = event.types.filter((x) => x.kind === 'entry');

  const closed = stateAt(event, serverNow());
  const max = event.max_per_order;
  const count = picked.length + Object.values(qty).reduce((a, b) => a + b, 0);

  const seatName = (key: string, list = planSeatMap) => {
    const s = list.get(key);
    return s ? seatText({ place: s.place, row: s.row, seat: s.seat }, lang) : '';
  };
  // Priced in the database's order: entry tickets by event.types, then the seats as they are sent.
  const now = serverNow();
  const tickets = [
    ...entryTypes.flatMap((x) => Array.from({ length: qty[x.id] ?? 0 }, () => ({ key: x.id, type: x.id, price: x.price }))),
    ...picked.map((key) => {
      const type = types.get(publicSeats.get(key)?.t ?? '');
      return { key, type: type?.id ?? '', price: type?.price ?? 0 };
    }),
  ];
  const priced = priceOrder(tickets, event.sales, promo, now);
  const { subtotal, discount, total } = priced;
  /** One line of the summary: its tickets before and after the sale. */
  const sums = (key: string) => {
    const mine = priced.lines.filter((_, i) => tickets[i].key === key);
    const add = (of: 'price' | 'amount') => mine.reduce((n, l) => n + Math.round(l[of] * 100), 0) / 100;
    return { full: add('price'), price: add('amount'), sold: mine.filter((l) => l.sale).length };
  };
  const lines = [
    ...picked.map((key) => ({ id: key, type: types.get(publicSeats.get(key)?.t ?? ''), text: seatName(key), n: 1, seat: true, ...sums(key) })),
    ...entryTypes.filter((x) => qty[x.id]).map((type) => ({ id: type.id, type, text: '', n: qty[type.id], seat: false, ...sums(type.id) })),
  ];
  const hint = moreHint(tickets, event, promo, now, lang);
  const notes = limitNotes(tickets, priced, event, now, lang);
  // What the discount line is called; without sales the window reads as before.
  const discountName = priced.by === 'sale' ? saleNames(priced, event.sales, lang) : priced.by === 'promo' && event.sales?.length ? `${t.promo} ${promo?.code}` : t.discount;
  /** The price of one ticket of this type on its own, with the old one when a sale lowers it. */
  const each = (type: TicketType) => <Price was={type.price} value={salePrice(type, event.sales, now)?.price ?? type.price} lang={lang} />;
  // A sale that runs out while the order is open: say that the sum has changed.
  const used = useRef<PublicSale[]>([]);
  const usedIds = [...new Set(priced.lines.map((l) => l.sale))].join();
  useEffect(() => {
    if (used.current.some((s) => s.ends_at && Date.parse(s.ends_at) <= serverNow()) && count) setFormError({ code: 'sale_over' });
    used.current = (event.sales ?? []).filter((s) => priced.lines.some((l) => l.sale === s.id));
  }, [usedIds]);
  // The same for a price that has just started.
  const priceKey = event.types.map((x) => x.price).join();
  const lastPrices = useRef(priceKey);
  useEffect(() => {
    if (lastPrices.current !== priceKey && count) setFormError({ code: 'price_changed' });
    lastPrices.current = priceKey;
  }, [priceKey]);
  // The usual rules stand next to each way to pay; only an event's own text is shown in full.
  const payNote = tr(event.pay_note, lang) === t.payDefault ? '' : tr(event.pay_note, lang);

  useEffect(() => {
    const el = dialog.current;
    if (!el) return;
    if (open && !el.open) el.showModal();
    if (!open && el.open) el.close();
  }, [open]);
  useEffect(() => {
    if (!open) return;
    dialog.current?.querySelector('.ev-order-scroll')?.scrollTo(0, 0);
    top.current?.focus({ preventScroll: true });
  }, [step, open]);
  // A refusal must be seen, not only announced.
  useEffect(() => {
    if (formError) dialog.current?.querySelector('.ev-alert')?.scrollIntoView({ block: 'nearest' });
  }, [formError]);

  /** Drops places that someone else took, and quantities that no longer fit. */
  const prune = (fresh: EventFull) => {
    const free = new Set(fresh.seats.filter((s) => !s.busy).map((s) => s.k));
    const gone = picked.filter((k) => !free.has(k));
    if (gone.length) {
      setPicked((now) => now.filter((k) => free.has(k)));
      setFormError({ code: 'seat_taken', seats: gone.map((k) => seatName(k)).filter(Boolean).join('; ') });
      setStep('choose');
    }
    let less = false;
    const next = { ...qty };
    for (const [id, n] of Object.entries(qty)) {
      const type = fresh.types.find((x) => x.id === id);
      const fits = !type ? 0 : type.left === null ? n : Math.min(n, type.left);
      if (fits !== n) {
        less = true;
        next[id] = fits;
      }
    }
    if (less) {
      setQty(next);
      setFormError({ code: 'no_places' });
      setStep('choose');
    }
    return gone.length > 0 || less;
  };
  useEffect(() => {
    if (step !== 'done' && !lock.current) prune(event);
  }, [event]);

  const room = (type: TicketType) => Math.min(type.left ?? Infinity, (qty[type.id] ?? 0) + Math.max(0, max - count));
  const setCount = (type: TicketType, n: number) => {
    setFormError(null);
    setQty((q) => ({ ...q, [type.id]: Math.max(0, Math.min(n, room(type))) }));
  };
  const seatState = (s: PlanSeat) => (picked.includes(s.key) ? 'picked' : publicSeats.get(s.key)?.busy === false ? 'free' : 'busy');
  const onSeat = (s: PlanSeat) => {
    setFormError(null);
    if (picked.includes(s.key)) setPicked(picked.filter((k) => k !== s.key));
    else if (count >= max) setFormError({ code: 'too_many' });
    else if (publicSeats.get(s.key)?.busy === false) setPicked([...picked, s.key]);
  };
  const zoneTypes = (zone: string) => entryTypes.filter((x) => x.zone === zone);
  const onZone = (zone: string) => {
    const type = zoneTypes(zone).find((x) => (qty[x.id] ?? 0) < room(x));
    if (type) setCount(type, (qty[type.id] ?? 0) + 1);
    else if (count >= max) setFormError({ code: 'too_many' });
  };
  const zoneNote = (zone: string) => {
    const type = zoneTypes(zone)[0] ?? event.types.find((x) => x.zone === zone);
    if (!type) return undefined;
    const price = salePrice(type, event.sales, now)?.price ?? type.price;
    return type.left === 0 ? t.none : price ? money(price) : t.free;
  };
  const pickedZones: Record<string, number> = {};
  for (const x of entryTypes) if (x.zone && qty[x.id]) pickedZones[x.zone] = (pickedZones[x.zone] ?? 0) + qty[x.id];

  const set = (name: keyof typeof emptyForm, value: string | boolean) => {
    setForm((f) => ({ ...f, [name]: value }));
    setErrors((e) => ({ ...e, [name === 'docKind' ? 'doc' : name]: undefined }));
    if (name === 'promo') {
      setPromoError('');
      setPromo((p) => (p && p.code.toLowerCase() === String(value).trim().toLowerCase() ? p : null));
    }
  };

  const validate = (): Partial<Record<Field, string>> => {
    const e: Partial<Record<Field, string>> = {};
    if (!/\S\s+\S/.test(form.name.trim())) e.name = t.errors.name; // first and last name
    if (!validPhone(form.phone)) e.phone = t.errors.phone;
    if (!/^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]{2,}$/.test(form.email.trim())) e.email = t.errors.email;
    if (form.docKind === 'tz' ? !validTz(form.doc) : !/^[A-Za-z0-9]{5,20}$/.test(form.doc.replace(/[\s-]/g, '')))
      e.doc = form.docKind === 'tz' ? t.errors.tz : t.errors.passport;
    if (total > 0 && !form.pay) e.pay = t.errors.pay;
    if (!form.consent) e.consent = t.errors.consent;
    return e;
  };
  const focusField = (name: Field | 'promo') => setTimeout(() => dialog.current?.querySelector<HTMLElement>(`[name="${name}"]`)?.focus(), 0);

  /** Returns the applied code, or null with the reason shown under the field. */
  const applyPromo = async (): Promise<Promo | null> => {
    const code = form.promo.trim();
    if (!code) return null;
    setPromoBusy(true);
    setPromoError('');
    try {
      const res = await checkPromo(event.id, code);
      if (res.ok) {
        const p = { code: res.code, percent: res.percent, amount: res.amount };
        setPromo(p);
        return p;
      }
      setPromo(null);
      setPromoError(res.error === 'rate' ? t.errors.rate : t.errors[res.error]);
    } catch {
      setPromoError(t.loadFailed);
    } finally {
      setPromoBusy(false);
    }
    return null;
  };

  const refuse = async (error: OrderError) => {
    if (error === 'name' || error === 'phone' || error === 'email' || error === 'doc') {
      const text = error === 'doc' ? (form.docKind === 'tz' ? t.errors.tz : t.errors.passport) : t.errors[error];
      setErrors({ [error]: text });
      focusField(error);
    } else if (error === 'promo_invalid' || error === 'promo_expired' || error === 'promo_used') {
      setPromo(null);
      setPromoError(t.errors[error]);
      focusField('promo');
    } else if (error === 'seat_taken' || error === 'no_places' || error === 'closed') {
      const fresh = await reload();
      if (!fresh || !prune(fresh)) {
        setFormError(error === 'seat_taken' ? { code: 'seat_taken', seats: '' } : { code: error });
        setStep('choose');
      }
    } else if (error === 'empty' || error === 'too_many') {
      setFormError({ code: error });
      setStep('choose');
    } else if (error === 'price_changed') {
      await reload();
      if (promo) await applyPromo();
      setFormError({ code: error });
    } else setFormError({ code: error === 'too_many_unpaid' || error === 'rate' ? error : 'network' });
  };

  const submit = async (e: Event) => {
    e.preventDefault();
    if (lock.current || closed !== 'open') return;
    setFormError(null);
    if (!count) {
      setStep('choose');
      setFormError({ code: 'empty' });
      return;
    }
    const bad = validate();
    setErrors(bad);
    const first = (Object.keys(bad) as Field[])[0];
    if (first) return focusField(first);
    lock.current = true;
    setSending(true);
    try {
      // A typed but not applied code: apply it and let the person see the new total first.
      if (form.promo.trim() && !promo) {
        await applyPromo();
        return;
      }
      const order: NewOrder = {
        event: event.id,
        lang,
        name: form.name.trim().replace(/\s+/g, ' '),
        phone: normPhone(form.phone),
        email: form.email.trim(),
        doc_kind: form.docKind,
        doc: form.doc.replace(/[\s-]/g, '').toUpperCase(),
        // A sale and a code do not add up: the code is sent only when the sale is not the better one.
        ...(promo && priced.by !== 'sale' ? { promo: promo.code } : {}),
        ...(total > 0 && form.pay ? { pay_by: form.pay } : {}),
        items: entryTypes.filter((x) => qty[x.id]).map((x) => ({ type: x.id, qty: qty[x.id] })),
        seats: picked,
        expect: total,
      };
      // The same form sent again after a lost connection is the same order.
      const body = JSON.stringify(order);
      if (attempt.current.body !== body) attempt.current = { body, id: crypto.randomUUID() };
      const res = await createOrder({ ...order, request: attempt.current.id });
      if (!res.ok) return await refuse(res.error);
      try {
        sessionStorage.setItem(`2m-phone-${res.token}`, normPhone(form.phone));
      } catch {
        /* private mode */
      }
      setToken(res.token);
      setStep('done');
      setPicked([]);
      setQty({});
      setPromo(null);
      // replace: "back" from the tickets returns to the event, not to a sent form
      location.replace(`/${lang}/tickets/#${res.token}`);
    } catch {
      setFormError({ code: 'network' });
    } finally {
      lock.current = false;
      setSending(false);
    }
  };

  const message = !formError
    ? ''
    : formError.code === 'seat_taken'
      ? formError.seats
        ? t.errors.seat_taken(formError.seats)
        : t.errors.seat_taken_plain
      : formError.code === 'price_changed' || formError.code === 'sale_over'
        ? t.errors[formError.code](money(total))
        : t.errors[formError.code];
  const alert = (
    <div role="alert">
      {message && (
        <p class="ev-alert">
          {message} {formError?.code === 'too_many_unpaid' && <a class="ev-link" href={`/${lang}/tickets/`}>{t.openTickets}</a>}
        </p>
      )}
    </div>
  );

  const stepper = (type: TicketType) => {
    const n = qty[type.id] ?? 0;
    return (
      <li key={type.id} class="ev-qty">
        <span class="ev-swatch" style={{ background: type.color }} />
        <span class="ev-qty-name">
          <b dir="auto">{tr(type.name, lang)}</b>
          <span>{each(type)}</span>
          {type.left !== null && type.left <= 10 && <em>{type.left > 0 ? t.left(type.left) : t.none}</em>}
        </span>
        <span class="ev-qty-buttons">
          <button type="button" onClick={() => setCount(type, n - 1)} disabled={!n} aria-label={`${t.less}: ${tr(type.name, lang)}`}>−</button>
          <output aria-live="polite">{n}</output>
          <button type="button" onClick={() => setCount(type, n + 1)} disabled={n >= room(type)} aria-label={`${t.more}: ${tr(type.name, lang)}`}>+</button>
        </span>
      </li>
    );
  };

  const stub = (
    <aside class="ev-stub ev-summary" aria-label={t.orderTitle}>
      <div class="ev-stub-part">
        <p class="ev-stub-title" dir="auto">{tr(event.title, lang)}</p>
        <p class="ev-stub-sub">{dateTime(event.starts_at, lang)}</p>
      </div>
      <div class="ev-perf" />
      <div class="ev-stub-part">
        {lines.length ? (
          <ul class="ev-lines">
            {lines.map((l) => (
              <li key={l.id}>
                <span>
                  <b dir="auto">{tr(l.type?.name, lang)}{l.n > 1 ? ` × ${l.n}` : ''}</b>
                  {l.text && <span>{l.text}</span>}
                  {l.sold > 0 && l.sold < l.n && <span>{t.salePart(l.sold, l.n)}</span>}
                </span>
                <span class={`ev-num${l.full > l.price ? ' ev-two' : ''}`}><Price was={l.full} value={l.price} lang={lang} /></span>
                {l.seat && step === 'choose' ? (
                  <button type="button" onClick={() => setPicked(picked.filter((k) => k !== l.id))} aria-label={`${t.remove}: ${l.text}`}>×</button>
                ) : null}
              </li>
            ))}
          </ul>
        ) : (
          <p class="ev-stub-sub">{t.emptyOrder}</p>
        )}
        {notes.map((n) => <p class="ev-sale-note" key={n}>{n}</p>)}
        {discount > 0 && (
          <dl class="ev-sums">
            <div><dt>{t.subtotal}</dt><dd>{money(subtotal)}</dd></div>
            <div><dt dir="auto">{discountName}</dt><dd>{minus(discount)}</dd></div>
          </dl>
        )}
      </div>
      <div class="ev-perf" />
      <div class="ev-stub-part ev-total">
        <span>{t.total}</span>
        <b aria-live="polite">{count && !total ? t.free : money(total)}</b>
      </div>
    </aside>
  );

  const input = (name: 'name' | 'phone' | 'email' | 'doc', label: string, extra: object) => (
    <div class="field">
      <label for={`ev-${name}`}>{label}</label>
      <input
        id={`ev-${name}`}
        name={name}
        value={form[name]}
        onInput={(e) => set(name, e.currentTarget.value)}
        aria-invalid={!!errors[name]}
        aria-describedby={errors[name] ? `ev-${name}-error` : name === 'doc' ? 'ev-doc-why' : undefined}
        {...extra}
      />
      {errors[name] && <span class="ev-error" id={`ev-${name}-error`}>{errors[name]}</span>}
    </div>
  );

  return (
    <dialog
      ref={dialog}
      class="ev ev-order"
      aria-labelledby="ev-order-title"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      {open && (
        <form class="ev-order-form" onSubmit={submit} noValidate>
          <header class="ev-order-head">
            <div class="wrap">
              <h2 id="ev-order-title" ref={top} tabIndex={-1}>{t.orderTitle}</h2>
              <ol class="ev-steps" aria-label={t.stepsLabel}>
                <li aria-current={step === 'choose' ? 'step' : undefined}>{t.stepChoose}</li>
                <li aria-current={step === 'details' ? 'step' : undefined}>{t.stepDetails}</li>
              </ol>
              <button type="button" class="ev-close" onClick={onClose} aria-label={t.close}>×</button>
            </div>
          </header>
          <div class="ev-order-scroll">
            {step === 'done' ? (
              <div class="wrap ev-done" role="status">
                <p class="lede">{t.done}</p>
                <a class="btn ev-btn" href={`/${lang}/tickets/#${token}`}>{t.openTickets}</a>
              </div>
            ) : (
              <div class={`wrap ev-order-grid${step === 'choose' && event.plan ? ' ev-has-plan' : ''}`}>
                <div class="ev-order-main">
                  {closed !== 'open' && <p class="ev-notice">{t.stateLong[closed]}</p>}
                  {alert}
                  {step === 'choose' ? (
                    <>
                      <p class="ev-hint">
                        {event.plan && planSeatMap.size ? t.chooseHall : t.chooseQty} {t.maxNote(max)}
                      </p>
                      {event.plan && (
                        <PlanView plan={event.plan} lang={lang} seatState={seatState} onSeat={onSeat} onZone={onZone} zoneNote={zoneNote} pickedZones={pickedZones} />
                      )}
                      {event.plan && planSeatMap.size > 0 && (
                        <ul class="ev-legend">
                          {event.types.filter((x) => x.kind === 'seat').map((x) => (
                            <li key={x.id}>
                              <span class="ev-swatch" style={{ background: x.color }} />
                              <span dir="auto">{tr(x.name, lang)}</span> <b>{each(x)}</b>
                            </li>
                          ))}
                        </ul>
                      )}
                      {entryTypes.length > 0 && <ul class="ev-qtys">{entryTypes.map(stepper)}</ul>}
                      {hint && <p class="ev-sale-hint" role="status">{hint}</p>}
                    </>
                  ) : (
                    <>
                      <div class="ev-fields">
                        {input('name', t.name, { autoComplete: 'name', maxLength: 80, dir: 'auto' })}
                        {input('phone', t.phone, { type: 'tel', autoComplete: 'tel', inputMode: 'tel', dir: 'ltr', maxLength: 24 })}
                        {input('email', t.email, { type: 'email', autoComplete: 'email', inputMode: 'email', dir: 'ltr', maxLength: 120 })}
                        <fieldset class="ev-switch">
                          <legend>{t.docKind}</legend>
                          {(['tz', 'passport'] as const).map((kind) => (
                            <label key={kind}>
                              <input type="radio" name="docKind" checked={form.docKind === kind} onChange={() => set('docKind', kind)} />
                              <span>{kind === 'tz' ? t.docTz : t.docPassport}</span>
                            </label>
                          ))}
                        </fieldset>
                        {input('doc', form.docKind === 'tz' ? t.tzNumber : t.passportNumber, {
                          autoComplete: 'off', dir: 'ltr', maxLength: 20, inputMode: form.docKind === 'tz' ? 'numeric' : 'text',
                        })}
                        <p class="ev-why" id="ev-doc-why">{t.docWhy}</p>
                        <div class="field">
                          <label for="ev-promo">{t.promo}</label>
                          <span class="ev-promo">
                            <input
                              id="ev-promo"
                              name="promo"
                              value={form.promo}
                              dir="ltr"
                              autoComplete="off"
                              autoCapitalize="characters"
                              maxLength={40}
                              aria-invalid={!!promoError}
                              onInput={(e) => set('promo', e.currentTarget.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  e.preventDefault();
                                  applyPromo();
                                }
                              }}
                            />
                            <button type="button" class="btn outline ev-btn" onClick={applyPromo} disabled={promoBusy || !form.promo.trim()}>{t.apply}</button>
                          </span>
                          <span class={promoError ? 'ev-error' : 'ev-ok'} role="status">{promoError || (promo ? (priced.by === 'sale' ? t.saleBetter : t.applied(promo.code)) : '')}</span>
                        </div>
                      </div>
                      {total > 0 && (
                        <fieldset class="ev-switch ev-ways" aria-describedby="ev-pay-rule">
                          <legend>{t.payTitle}</legend>
                          {PAY_METHODS.map((k) => (
                            <label key={k}>
                              <input type="radio" name="pay" checked={form.pay === k} aria-invalid={!!errors.pay} onChange={() => set('pay', k)} />
                              <span>{t.payWay[k]}</span>
                            </label>
                          ))}
                          <p id="ev-pay-rule" class={errors.pay ? 'ev-error' : 'ev-pay-rule'} role="status">
                            {errors.pay || (form.pay && (AT_DOOR.includes(form.pay) ? t.payAtDoor : t.payContact))}
                          </p>
                          {payNote && <p class="ev-pay-note" dir="auto"><PhoneText text={payNote} /></p>}
                        </fieldset>
                      )}
                      <label class="ev-check">
                        <input type="checkbox" name="consent" checked={form.consent} onChange={(e) => set('consent', e.currentTarget.checked)} aria-invalid={!!errors.consent} />
                        <span>{t.consent}</span>
                      </label>
                      {errors.consent && <p class="ev-error">{errors.consent}</p>}
                    </>
                  )}
                </div>
                {stub}
              </div>
            )}
          </div>
          {step !== 'done' && (
            <footer class="ev-order-foot">
              <div class="wrap">
                {step === 'choose' ? (
                  <>
                    <b class="ev-foot-total">{count ? (total ? money(total) : t.free) : ''}</b>
                    <button
                      key="next"
                      type="button"
                      class="btn ev-btn"
                      disabled={closed !== 'open'}
                      onClick={() => {
                        if (!count) return setFormError({ code: 'empty' });
                        setFormError(null);
                        setStep('details');
                      }}
                    >
                      {t.next}
                    </button>
                  </>
                ) : (
                  <>
                    <button key="back" type="button" class="btn outline ev-btn" onClick={() => { setFormError(null); setStep('choose'); }}>{t.previous}</button>
                    <b class="ev-foot-total">{total ? money(total) : t.free}</b>
                    <button key="send" type="submit" class="btn ev-btn" disabled={sending || promoBusy || closed !== 'open'}>
                      {sending ? t.submitting : t.submit}
                    </button>
                  </>
                )}
              </div>
            </footer>
          )}
        </form>
      )}
    </dialog>
  );
}
