// An event while it is being edited, and its way to and from the database shapes.
import { money, tr } from '../../lib/format';
import { planSeats, standingCapacity } from '../../lib/plan';
import { priceOf } from '../../lib/price';
import type { Lang } from '../../lib/config';
import type * as T from '../../lib/types';
import { SLUG_RE, autoSlug, fromWall, nextDay, toWall, uid } from './lib';

export interface PlainType { ui: string; id: string | null; name: T.L10n; price: string; capacity: string }
/** Another price from a moment on, at the desk, on the site or both. `prices` by priceKey: empty = unchanged. */
export interface PriceDraft { ui: string; when: T.PriceRule['when']; date: string; time: string; place: T.PriceRule['place']; show: boolean; prices: Record<string, string> }
export const zoneKey = (zone: string) => `zone:${zone}`;
export interface Draft {
  id: string | null;
  status: T.AdminEvent['status'];
  slug: string;
  slugManual: boolean;
  title: T.L10n; summary: T.L10n; description: T.L10n; place: T.L10n; address: T.L10n;
  map_url: string;
  date: string; start: string; end: string;
  poster: string | null; poster_small: string | null;
  mode: 'plain' | 'hall';
  hall_id: string | null; layout_id: string | null; plan: T.Plan | null;
  /** By zone key: what a plan copy can't hold. */
  zonePrice: Record<string, string>;
  zoneId: Record<string, string>;
  types: PlainType[];
  rules: PriceDraft[];
  capacity: string;
  max_per_order: string;
  sales_open: boolean;
  until_date: string; until_time: string;
  pay_note: T.L10n;
}

export const newType = (name: T.L10n = {}): PlainType => ({ ui: uid(), id: null, name, price: '', capacity: '' });
export const newRule = (): PriceDraft => ({ ui: uid(), when: 'at', date: '', time: '', place: 'both', show: true, prices: {} });

export const emptyDraft = (): Draft => ({
  id: null, status: 'draft', slug: '', slugManual: false,
  title: {}, summary: {}, description: {}, place: {}, address: {}, map_url: '',
  date: '', start: '', end: '', poster: null, poster_small: null,
  mode: 'plain', hall_id: null, layout_id: null, plan: null, zonePrice: {}, zoneId: {}, rules: [],
  types: [newType({ ru: 'Входной билет', en: 'Entry ticket', he: 'כרטיס כניסה' })],
  capacity: '', max_per_order: '10', sales_open: true, until_date: '', until_time: '', pay_note: {},
});

export function toDraft(e: T.AdminEvent): Draft {
  const start = toWall(e.starts_at), end = toWall(e.ends_at), until = toWall(e.sales_until);
  const types = [...e.types].sort((a, b) => a.sort - b.sort);
  return {
    id: e.id, status: e.status, slug: e.slug,
    slugManual: e.status !== 'draft' || e.slug !== autoSlug(e.title, start.date),
    title: e.title ?? {}, summary: e.summary ?? {}, description: e.description ?? {}, place: e.place ?? {}, address: e.address ?? {},
    map_url: e.map_url ?? '', date: start.date, start: start.time, end: end.time,
    poster: e.poster, poster_small: e.poster_small,
    mode: e.plan ? 'hall' : 'plain', hall_id: e.hall_id, layout_id: e.layout_id, plan: e.plan,
    zonePrice: Object.fromEntries(types.filter((t) => t.zone).map((t) => [t.zone!, String(t.price)])),
    rules: (e.price_rules ?? []).map((r, i) => ({
      ui: `rule${i}`, when: r.when, ...toWall(r.at), place: r.place, show: r.show,
      prices: Object.fromEntries(types.filter((t) => t.prices?.[i] != null).map((t) => [t.zone ? zoneKey(t.zone) : t.id, String(t.prices![i])])),
    })),
    zoneId: Object.fromEntries(types.filter((t) => t.zone).map((t) => [t.zone!, t.id])),
    types: types.filter((t) => !t.zone).map((t) => ({ ui: t.id, id: t.id, name: t.name, price: String(t.price), capacity: t.capacity == null ? '' : String(t.capacity) })),
    capacity: e.capacity == null ? '' : String(e.capacity),
    max_per_order: String(e.max_per_order),
    sales_open: e.sales_open, until_date: until.date, until_time: until.time, pay_note: e.pay_note ?? {},
  };
}

/** Zones of the plan that hold any place: each becomes a ticket type. */
export function planZones(plan: T.Plan) {
  const seats = planSeats(plan);
  return plan.zones.map((z) => {
    const mine = z.kind === 'seats' ? seats.filter((s) => s.zone === z.key) : [];
    const places = z.kind === 'seats' ? mine.filter((s) => !s.off).length : standingCapacity(plan, z.key);
    return { zone: z, places, used: mine.length > 0 || places > 0 };
  });
}

export const times = (d: Draft) => {
  const starts_at = d.date && d.start ? fromWall(d.date, d.start) : null;
  // An end earlier than the start is after midnight.
  const ends_at = starts_at && d.end ? fromWall(d.end <= d.start ? nextDay(d.date) : d.date, d.end) : null;
  const sales_until = d.until_date ? fromWall(d.until_date, d.until_time || '23:59') : null;
  return { starts_at, ends_at, sales_until };
};

const clean = (l: T.L10n): T.L10n => Object.fromEntries(Object.entries(l).map(([k, v]) => [k, v?.trim()]).filter(([, v]) => v));
const okPrice = (s: string) => s.trim() !== '' && Number(s.replace(',', '.')) >= 0;
const price = (s: string) => Math.round(Number(s.replace(',', '.') || 0) * 100) / 100;
/** Empty = this rule leaves the price as it is. */
const other = (r: PriceDraft, key: string) => (r.prices[key]?.trim() ? price(r.prices[key]) : null);

/** Everything on sale in this event, with the key of its price in the rules. */
export const priced = (d: Draft): { key: string; name: string; price: string }[] => [
  ...(d.mode === 'hall' && d.plan ? planZones(d.plan).filter((z) => z.used).map((z) => ({ key: zoneKey(z.zone.key), name: tr(z.zone.name, 'ru') || 'Зона без названия', price: d.zonePrice[z.zone.key] ?? '' })) : []),
  ...d.types.map((t, i) => ({ key: t.ui, name: tr(t.name, 'ru') || `Билет ${i + 1}`, price: t.price })),
];

/** When a rule starts, ms; NaN = not known yet. private.rule_from() in the database does the same. */
export function ruleStart(r: PriceDraft, d: Draft): number {
  if (r.when === 'now') return -Infinity;
  if (r.when === 'at') return Date.parse(fromWall(r.date, r.time || '00:00') ?? '');
  return Math.min(Date.parse(fromWall(d.date, '00:00') ?? ''), Date.parse(times(d).starts_at ?? '') - 6 * 3600_000);
}

/** What each ticket costs now and after every change: the rules put together, for the owner to check. at null = now. */
export function priceTable(d: Draft, now: number): { name: string; rows: { at: string | null; site: number; desk: number }[] }[] {
  const starts = d.rules.map((r) => ruleStart(r, d));
  return priced(d).filter((x) => okPrice(x.price)).map((x) => {
    const rules = d.rules.map((r, i) => ({ at: starts[i], place: r.place, price: okPrice(r.prices[x.key] ?? '') ? other(r, x.key) : null }));
    const rows: { at: string | null; site: number; desk: number }[] = [];
    for (const at of [now, ...new Set(starts.filter((s) => s > now))].sort((a, b) => a - b)) {
      const row = { at: at === now ? null : new Date(at).toISOString(), site: priceOf(price(x.price), rules, false, at), desk: priceOf(price(x.price), rules, true, at) };
      const last = rows[rows.length - 1];
      if (!last || last.site !== row.site || last.desk !== row.desk) rows.push(row);
    }
    return { name: x.name, rows };
  });
}

export function toSave(d: Draft, status = d.status): T.SaveEvent {
  const plan = d.mode === 'hall' ? d.plan : null;
  // A zone without a price isn't on sale: saved as 0 it would silently become free.
  const zones = plan ? planZones(plan).filter((z) => z.used && (d.zonePrice[z.zone.key] ?? '').trim()) : [];
  const zoneTypes: T.SaveEvent['types'] = zones.map((z) => ({
    id: d.zoneId[z.zone.key] ?? null, zone: z.zone.key, kind: z.zone.kind === 'seats' ? 'seat' : 'entry', name: z.zone.name,
    price: price(d.zonePrice[z.zone.key] ?? ''), prices: d.rules.map((r) => other(r, zoneKey(z.zone.key))), capacity: z.zone.kind === 'standing' ? z.places : null, color: z.zone.color, sort: 0,
  }));
  const plain: T.SaveEvent['types'] = d.types.map((t) => ({
    id: t.id, zone: null, kind: 'entry', name: clean(t.name), price: price(t.price), prices: d.rules.map((r) => other(r, t.ui)),
    capacity: t.capacity.trim() ? Math.floor(Number(t.capacity)) : null, color: '#ffe500', sort: 0,
  }));
  const seatZones = new Set(zones.filter((z) => z.zone.kind === 'seats').map((z) => z.zone.key));
  return {
    id: d.id, slug: slugOf(d), status,
    title: clean(d.title), summary: clean(d.summary), description: clean(d.description), place: clean(d.place), address: clean(d.address),
    map_url: d.map_url.trim(), ...times(d),
    poster: d.poster, poster_small: d.poster_small,
    hall_id: plan ? d.hall_id : null, layout_id: plan ? d.layout_id : null, plan,
    capacity: d.capacity.trim() ? Math.floor(Number(d.capacity)) : null,
    max_per_order: Math.floor(Number(d.max_per_order)) || 10,
    sales_open: d.sales_open, pay_note: clean(d.pay_note), 
    price_rules: d.rules.map((r) => ({ when: r.when, at: r.when === 'at' ? fromWall(r.date, r.time || '00:00') : null, place: r.place, show: r.show })),
    types: [...zoneTypes, ...plain].map((t, sort) => ({ ...t, sort })),
    seats: plan ? planSeats(plan).filter((s) => seatZones.has(s.zone)).map((s) => ({ key: s.key, zone: s.zone, place: s.place, row: s.row, seat: s.seat, off: s.off })) : [],
  };
}

export const slugOf = (d: Draft) => (d.slugManual ? d.slug.trim() : autoSlug(d.title, d.date));
export type Errors = Record<string, string>;

/** What can be told before asking the server. A draft may be unfinished; a published event may not. */
export function validate(d: Draft, status: Draft['status']): Errors {
  const e: Errors = {};
  const live = status !== 'draft';
  if (!tr(d.title, 'ru')) e.title = 'Введите название хотя бы на одном языке.';
  if (live && (!d.date || !d.start)) e.date = 'Укажите дату и время начала.';
  if (!d.date && (d.start || d.end)) e.date = 'Укажите дату.';
  if (d.date && !d.start) e.date = 'Укажите время начала.';
  const slug = slugOf(d);
  if (!SLUG_RE.test(slug) || slug.length < 3 || slug.length > 80 || slug.startsWith('etude-')) e.slug = 'Только латинские буквы, цифры и дефисы, от 3 до 80 знаков; начало «etude-» занято.';
  if (d.map_url.trim() && !/^https?:\/\//i.test(d.map_url.trim())) e.map_url = 'Ссылка должна начинаться с https://';
  const max = Number(d.max_per_order);
  if (!Number.isInteger(max) || max < 1 || max > 50) e.max = 'От 1 до 50.';
  const whole = (s: string) => !s.trim() || (Number.isInteger(Number(s)) && Number(s) > 0);
  if (!whole(d.capacity)) e.capacity = 'Целое число больше нуля или пусто.';
  d.types.forEach((t) => {
    if (!tr(t.name, 'ru')) e[`type:${t.ui}`] = 'Введите название билета.';
    else if (!okPrice(t.price)) e[`type:${t.ui}`] = 'Укажите цену (0 — бесплатно).';
    else if (!whole(t.capacity)) e[`type:${t.ui}`] = 'Лимит — целое число больше нуля или пусто.';
  });
  if (d.mode === 'hall') {
    if (!d.plan) e.hall = 'Выберите зал и схему.';
    else {
      for (const z of planZones(d.plan).filter((x) => x.used)) {
        const p = d.zonePrice[z.zone.key] ?? '';
        if (p.trim() ? !okPrice(p) : live) e[`zone:${z.zone.key}`] = 'Укажите цену (0 — бесплатно).';
      }
      if (live && !planZones(d.plan).some((x) => x.places > 0) && !d.types.length) e.types = 'В схеме нет ни одного места.';
    }
  } else if (live && !d.types.length) e.types = 'Добавьте хотя бы один тип билета.';
  const keys = priced(d).map((x) => x.key);
  for (const r of d.rules) {
    const mine = keys.map((k) => r.prices[k] ?? '').filter((s) => s.trim());
    if (r.when === 'at' && !r.date) e[`rule:${r.ui}`] = 'Укажите дату, с которой действует эта цена.';
    else if (!mine.length) e[`rule:${r.ui}`] = 'Впишите новую цену хотя бы для одного билета или уберите этот блок.';
    else if (!mine.every(okPrice)) e[`rule:${r.ui}`] = 'Цена — число (0 — бесплатно) или пусто.';
  }
  if (d.until_time && !d.until_date) e.until = 'Укажите дату окончания продаж.';
  return e;
}

/** The server's error codes as sentences, placed at their field. */
export function saveError(message: string, d: Draft): { field: string; text: string } {
  const [, code = message, rest = ''] = /(type_sold|seat_sold|slug_taken|bad_slug|no_date|no_title|no_types)(?::\s*(.*))?/.exec(message) ?? [];
  if (code === 'slug_taken') return { field: 'slug', text: 'Такой адрес уже занят другим мероприятием. Измените его.' };
  if (code === 'bad_slug') return { field: 'slug', text: 'Этот адрес не подходит. Только латинские буквы, цифры и дефисы, от 3 до 80 знаков.' };
  if (code === 'no_date') return { field: 'date', text: 'Укажите дату и время начала.' };
  if (code === 'no_title') return { field: 'title', text: 'Введите название хотя бы на одном языке.' };
  if (code === 'no_types') return { field: 'types', text: 'Нужен хотя бы один тип билета или зона с местами.' };
  if (code === 'type_sold') return { field: 'types', text: `На тип «${rest}» уже есть проданные билеты: его нельзя удалить или превратить в другой. Верните его или сначала отмените эти билеты.` };
  if (code === 'seat_sold') {
    const [row, seat] = rest.split('-');
    return { field: d.mode === 'hall' ? 'hall' : 'types', text: `Место уже продано (ряд или стол ${row}, место ${seat}): его нельзя убрать, перенумеровать или перевести в другую зону. Верните всё как было или сначала отмените билет.` };
  }
  if (/events_check|ends_at/.test(message)) return { field: 'date', text: 'Окончание не может быть раньше начала.' };
  if (/slug/.test(message)) return { field: 'slug', text: 'Этот адрес не подходит. Используйте латинские буквы, цифры и дефисы.' };
  return { field: 'form', text: `Не удалось сохранить: ${message}` };
}

export function priceText(d: Draft, lang: Lang): string {
  const s = toSave(d);
  const list = s.types.map((t) => t.price);
  if (!list.length) return '';
  const lo = Math.min(...list), hi = Math.max(...list);
  if (lo === hi) return lo ? money(lo) : { ru: 'Бесплатно', en: 'Free', he: 'חינם' }[lang];
  return `${{ ru: 'от', en: 'from', he: 'החל מ־' }[lang]} ${money(lo)}`;
}
