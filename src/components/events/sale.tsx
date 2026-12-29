// What the pages say about sales. The sums themselves are counted in lib/price.ts only.
import type { Lang } from '../../lib/config';
import { money, tr } from '../../lib/format';
import { priceOrder, saleOpen, type Priced, type PriceLine, type PromoRule } from '../../lib/price';
import type { EventFull, PublicSale, TicketType } from '../../lib/types';
import { eventsText, type EventsText } from '../../i18n/events';

/** A number with its sign or ₪, kept in order inside Hebrew text. */
const iso = (s: string) => `\u2066${s}\u2069`;
export const minus = (n: number) => iso(`−${money(n)}`);
export const percentOff = (n: number) => iso(`−${n}%`);

/** Whether the sale makes this ticket cheaper. */
export const touches = (sale: PublicSale, type: { id: string; price: number }) =>
  (!sale.types.length || sale.types.includes(type.id)) && (sale.price != null ? type.price > sale.price : type.price > 0);

/** Sales worth telling about: running, and cheaper for some ticket of this event. */
export const openSales = (event: Pick<EventFull, 'sales' | 'types'>, now: number) =>
  (event.sales ?? []).filter((s) => saleOpen(s, now) && event.types.some((x) => touches(s, x)));

/** −20%, −30 ₪ or "now 70 ₪". */
export const offText = (sale: PublicSale, t: EventsText) =>
  sale.percent != null ? percentOff(sale.percent) : sale.amount != null ? minus(sale.amount) : t.saleNow(iso(money(sale.price ?? 0)));

/** The names of the sales this order got, for the discount line. */
export function saleNames(priced: Priced, sales: PublicSale[] | undefined, lang: Lang): string {
  const ids = [...new Set(priced.lines.flatMap((l) => (l.sale ? [l.sale] : [])))];
  const names = new Set(ids.map((id) => tr(sales?.find((s) => s.id === id)?.name, lang)).filter(Boolean));
  return [...names].join(', ') || eventsText[lang].saleWord;
}

/** "Add 1 more ticket": the closest sale that a bigger order would get. */
function moreForSale(tickets: PriceLine[], event: EventFull, promo: PromoRule | null, now: number) {
  if (!tickets.length) return null;
  let best: { sale: PublicSale; n: number } | null = null;
  for (const sale of openSales(event, now)) {
    const n = sale.min_qty - tickets.length;
    if (n <= 0 || sale.min_qty > event.max_per_order || (best && n >= best.n)) continue;
    const type = event.types.find((x) => x.left !== 0 && touches(sale, x));
    if (!type) continue;
    const bigger = priceOrder([...tickets, ...Array<PriceLine>(n).fill({ type: type.id, price: type.price })], event.sales, promo, now);
    if (bigger.lines.some((l) => l.sale === sale.id)) best = { sale, n };
  }
  return best;
}

const typeNames = (sale: PublicSale, types: TicketType[], lang: Lang) =>
  sale.types.length && types.some((x) => !sale.types.includes(x.id))
    ? types.filter((x) => sale.types.includes(x.id)).map((x) => tr(x.name, lang)).join(', ')
    : '';

export function moreHint(tickets: PriceLine[], event: EventFull, promo: PromoRule | null, now: number, lang: Lang): string {
  const t = eventsText[lang];
  const more = moreForSale(tickets, event, promo, now);
  if (!more) return '';
  const only = typeNames(more.sale, event.types, lang);
  return t.saleMore(more.n, offText(more.sale, t)) + (only ? ` (${t.saleOnly(only)})` : '');
}

/** Why some tickets of the order stay at the full price: the sale's limit is reached. */
export function limitNotes(tickets: PriceLine[], priced: Priced, event: EventFull, now: number, lang: Lang): string[] {
  if (priced.by !== 'sale') return [];
  const t = eventsText[lang];
  const notes = openSales(event, now)
    .filter((s) => tickets.length >= s.min_qty && tickets.some((x, i) => !priced.lines[i].sale && touches(s, { id: x.type, price: x.price })))
    .map((s) => {
      const left = s.left ?? Infinity;
      if (s.per_order !== null && s.per_order <= left) return t.limitPer(s.per_order);
      return s.left === null ? '' : t.limitLeft(s.left);
    });
  return [...new Set(notes.filter(Boolean))];
}

/** The conditions of one sale, for the event page. */
export function saleTerms(sale: PublicSale, types: TicketType[], lang: Lang, until: string): string[] {
  const t = eventsText[lang];
  const only = typeNames(sale, types, lang);
  return [
    until && t.saleUntil(until),
    sale.left !== null && sale.left <= 50 ? t.saleLeft(sale.left) : '',
    sale.min_qty > 1 ? t.saleFrom(sale.min_qty) : '',
    sale.per_order !== null ? t.salePer(sale.per_order) : '',
    only && t.saleOnly(only),
  ].filter(Boolean);
}

/** A price, with the old one struck through when there is a lower one. */
export function Price({ was, value, lang }: { was?: number; value: number; lang: Lang }) {
  const t = eventsText[lang];
  const text = value ? money(value) : t.free;
  if (was === undefined || was <= value) return <>{text}</>;
  return (
    <>
      <span class="ev-sr">{t.priceWas} </span>
      <s>{money(was)}</s> <span class="ev-sr">{t.priceNow} </span>
      {text}
    </>
  );
}
