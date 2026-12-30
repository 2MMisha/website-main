// Pure helpers for texts, money, dates, phones and IDs. No imports with side effects.
import type { Lang } from './config';
import type { EventCard, L10n, TicketView } from './types';

const TIME_ZONE = 'Asia/Jerusalem';
const LOCALE: Record<Lang, string> = { en: 'en-GB', ru: 'ru-RU', he: 'he-IL' };

/** The text in the asked language, or else any filled one (he, then en, then ru). */
export function tr(l10n: L10n | null | undefined, lang: Lang): string {
  if (!l10n) return '';
  for (const l of [lang, 'he', 'en', 'ru'] as const) {
    const v = l10n[l]?.trim();
    if (v) return v;
  }
  return '';
}

/** `120 ₪`, `76.50 ₪` (the space never breaks). */
export function money(n: number): string {
  const whole = Math.round(n * 100) % 100 === 0;
  const s = n.toLocaleString('en-US', { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: 2 });
  return `${s}\u00a0₪`;
}

const FREE: Record<Lang, string> = { en: 'Free', ru: 'Бесплатно', he: 'חינם' };
export function priceRange(card: Pick<EventCard, 'price_from' | 'price_to'>, lang: Lang): string {
  const { price_from: from, price_to: to } = card;
  if (!from && !to) return FREE[lang];
  if (from === to) return money(from);
  // Some places are free, others are not.
  if (!from) return { en: `Free to ${money(to)}`, ru: `Бесплатно или до ${money(to)}`, he: `חינם או עד ${money(to)}` }[lang];
  return { en: `from ${money(from)}`, ru: `от ${money(from)}`, he: `החל מ־${money(from)}` }[lang];
}

const cache = new Map<string, Intl.DateTimeFormat>();
function fmt(iso: string, lang: Lang, options: Intl.DateTimeFormatOptions): string {
  const key = lang + JSON.stringify(options);
  let f = cache.get(key);
  if (!f) cache.set(key, (f = new Intl.DateTimeFormat(LOCALE[lang], { timeZone: TIME_ZONE, ...options })));
  return f.format(new Date(iso)).replace(/\s?г\.$/, '');
}
/** Saturday 16 January 2027 */
export const dateLong = (iso: string, lang: Lang) => fmt(iso, lang, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
/** 16 Jan */
export const dateShort = (iso: string, lang: Lang) => fmt(iso, lang, { day: 'numeric', month: 'short' });
const clock = (iso: string) => fmt(iso, 'en', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
/** 19:00–22:00, kept left to right inside Hebrew text. */
export function timeRange(start: string, end?: string | null): string {
  return `\u2066${clock(start)}${end ? `–${clock(end)}` : ''}\u2069`;
}
/** 16 January 2027, 19:00 */
export const dateTime = (iso: string, lang: Lang) => `${fmt(iso, lang, { day: 'numeric', month: 'long', year: 'numeric' })}, ${clock(iso)}`;
/** 25 January, or 25 January, 18:00 when it is not midnight. */
export const dayTime = (iso: string, lang: Lang) => fmt(iso, lang, { day: 'numeric', month: 'long' }) + (clock(iso) === '00:00' ? '' : `, ${clock(iso)}`);

/**
 * Digits only, with the country code: 054-779-8676 -> 972547798676.
 * A number typed without 0 or + is taken as already having its code.
 */
export function normPhone(phone: string): string {
  const raw = phone.trim();
  let d = raw.replace(/\D/g, '');
  if (!raw.startsWith('+')) {
    if (d.startsWith('00')) d = d.slice(2);
    else if (d.startsWith('0')) d = '972' + d.slice(1);
  }
  // +972 054... is a common way to type it
  return d.startsWith('9720') ? '972' + d.slice(4) : d;
}
export function validPhone(phone: string): boolean {
  if (!/^\s*\+?[\d\s().-]+$/.test(phone)) return false;
  const d = normPhone(phone);
  if (d.startsWith('972')) return /^972(5\d{8}|[23489]\d{7}|7\d{8})$/.test(d);
  return /^[1-9]\d{7,14}$/.test(d);
}

/** Israeli ID (teudat zeut): 5 to 9 digits whose last one is a check digit. */
export function validTz(value: string): boolean {
  const s = value.replace(/[\s-]/g, '');
  if (!/^\d{5,9}$/.test(s) || /^0+$/.test(s)) return false;
  let sum = 0;
  [...s.padStart(9, '0')].forEach((c, i) => {
    const n = Number(c) * ((i % 2) + 1);
    sum += n > 9 ? n - 9 : n;
  });
  return sum % 10 === 0;
}

/** "Ряд 3, место 5", "Table 2, seat 4"; empty for a ticket without a numbered place. */
export function seatText(ticket: Pick<TicketView, 'place' | 'row' | 'seat'>, lang: Lang): string {
  if (!ticket.place) return '';
  const word = {
    row: { en: 'Row', ru: 'Ряд', he: 'שורה' },
    table: { en: 'Table', ru: 'Стол', he: 'שולחן' },
    seat: { en: 'seat', ru: 'место', he: 'מקום' },
  };
  return `${word[ticket.place][lang]} ${ticket.row ?? ''}, ${word.seat[lang]} ${ticket.seat ?? ''}`;
}

/** A WhatsApp link; with an empty phone the person picks the chat. */
export function waLink(phone: string, text: string): string {
  return `https://wa.me/${phone ? normPhone(phone) : ''}?text=${encodeURIComponent(text)}`;
}
