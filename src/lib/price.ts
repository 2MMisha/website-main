// What an order costs: sales and promo codes. The one place on the pages that counts it.
// private.sale_lines() in the database counts by the same rules; tests/db.test.mjs holds the two together.
import type { EventFull, PriceRule, PublicSale } from './types';

export interface PromoRule { code: string; percent: number | null; amount: number | null }
/** One ticket of the order: entry tickets first, in the order of event.types, then the seats in the order they are sent. */
export interface PriceLine { type: string; price: number }
export interface Priced {
  lines: { price: number; amount: number; sale: string | null }[]; // amount: after the sale, before the promo code
  subtotal: number;
  discount: number;
  total: number;
  by: 'sale' | 'promo' | null; // what gave the discount: they do not add up, the buyer gets the better one
}

const ag = (n: number) => Math.round(n * 100);

/** The same rounding as the database: in agorot, never more than the tickets cost. */
export function discountOf(subtotal: number, promo: Pick<PromoRule, 'percent' | 'amount'> | null): number {
  if (!promo) return 0;
  const agorot = ag(subtotal);
  const off = promo.percent != null ? Math.round((agorot * promo.percent) / 100 + 1e-7) : ag(promo.amount ?? 0);
  return Math.min(agorot, off) / 100;
}

/** How much a sale takes off one ticket, in agorot. */
function savingOf(sale: PublicSale, price: number): number {
  const p = ag(price);
  if (sale.percent != null) return Math.floor((p * ag(sale.percent) + 5000) / 10000);
  if (sale.amount != null) return Math.min(p, ag(sale.amount));
  return Math.max(0, p - ag(sale.price ?? price));
}
const fits = (sale: PublicSale, type: string) => !sale.types.length || sale.types.includes(type);
/** Still running at `now` and with tickets left. */
export const saleOpen = (sale: PublicSale, now: number) => (!sale.ends_at || Date.parse(sale.ends_at) > now) && sale.left !== 0;

/**
 * What a ticket costs at `now`, by the event's other prices: of those that have started for this place the last one counts.
 * Of two that start together: the one for this place alone, then the later in the list. private.price_now() does the same.
 */
export function priceOf(base: number, rules: { at: number; place: PriceRule['place']; price: number | null }[], desk: boolean, now: number): number {
  let best: (typeof rules)[number] | undefined;
  for (const r of rules) {
    if (r.price === null || !(r.at <= now) || (r.place !== 'both' && r.place !== (desk ? 'desk' : 'site'))) continue;
    if (!best || r.at > best.at || (r.at === best.at && (r.place !== 'both' || best.place === 'both'))) best = r;
  }
  return best?.price ?? base;
}

/** The event for visitors at `now`: site prices that have started since the database answered are in force. */
export function siteEvent(event: EventFull, now: number): EventFull {
  const started = (t: EventFull['types'][number]) => t.later?.filter((l) => !l.desk && l.at && Date.parse(l.at) <= now) ?? [];
  if (!event.types.some((t) => started(t).length)) return event;
  return {
    ...event,
    types: event.types.map((t) => {
      const on = started(t);
      return on.length ? { ...t, price: on[on.length - 1].price, later: t.later!.filter((l) => !on.includes(l)) } : t;
    }),
  };
}

/** The event as the desk sells it: a price for the desk alone gets no sale, but its tickets count towards the size of the order. */
export function deskEvent(event: EventFull): EventFull {
  const own = new Set(event.types.filter((t) => t.door).map((t) => t.id));
  if (!own.size) return event;
  return {
    ...event,
    sales: event.sales
      ?.map((s) => ({ ...s, types: (s.types.length ? s.types : event.types.map((t) => t.id)).filter((id) => !own.has(id)) }))
      .filter((s) => s.types.length),
  };
}

/** The price of one ticket of this type bought on its own; null when no sale makes it cheaper. */
export function salePrice(type: { id: string; price: number }, sales: PublicSale[] | undefined, now: number): { price: number; sale: PublicSale } | null {
  let best: PublicSale | null = null, off = 0;
  for (const s of sales ?? []) {
    if (s.min_qty > 1 || !saleOpen(s, now) || !fits(s, type.id)) continue;
    const v = savingOf(s, type.price);
    if (v > off) { best = s; off = v; }
  }
  return best && { price: (ag(type.price) - off) / 100, sale: best };
}

/**
 * The whole order. Every ticket gets at most one sale. The biggest saving is given out first
 * (then the earlier ticket, then the earlier sale) while the sale has tickets left and the order is under its limit.
 */
export function priceOrder(tickets: PriceLine[], sales: PublicSale[] | undefined, promo: PromoRule | null, now: number): Priced {
  const open = (sales ?? []).filter((s) => saleOpen(s, now) && s.min_qty <= tickets.length);
  const pairs = tickets
    .flatMap((t, i) => open.map((s, k) => ({ i, k, off: fits(s, t.type) ? savingOf(s, t.price) : 0 })))
    .filter((p) => p.off > 0)
    .sort((a, b) => b.off - a.off || a.i - b.i || a.k - b.k);
  const rest = open.map((s) => Math.min(s.left ?? Infinity, s.per_order ?? Infinity));
  const lines: Priced['lines'] = tickets.map((t) => ({ price: t.price, amount: t.price, sale: null }));
  let off = 0;
  for (const p of pairs) {
    if (lines[p.i].sale || rest[p.k] <= 0) continue;
    rest[p.k]--;
    off += p.off;
    lines[p.i] = { price: tickets[p.i].price, amount: (ag(tickets[p.i].price) - p.off) / 100, sale: open[p.k].id };
  }
  const sub = tickets.reduce((n, t) => n + ag(t.price), 0);
  const code = ag(discountOf(sub / 100, promo));
  if (code > off) {
    return { lines: tickets.map((t) => ({ price: t.price, amount: t.price, sale: null })), subtotal: sub / 100, discount: code / 100, total: (sub - code) / 100, by: 'promo' };
  }
  return { lines, subtotal: sub / 100, discount: off / 100, total: (sub - off) / 100, by: off ? 'sale' : null };
}
