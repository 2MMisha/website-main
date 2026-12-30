// An event while it is being edited, and its way to and from the database shapes.
import { money, tr } from '../../lib/format';
import { planSeats, standingCapacity } from '../../lib/plan';
import type { Lang } from '../../lib/config';
import type * as T from '../../lib/types';
import { SLUG_RE, autoSlug, fromWall, nextDay, toWall, uid } from './lib';

export interface PlainType { ui: string; id: string | null; name: T.L10n; price: string; door: string; capacity: string }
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
  zoneDoor: Record<string, string>;
  zoneId: Record<string, string>;
  types: PlainType[];
  /** The door price: from the day of the event or always; shown to visitors or not. */
  door_always: boolean; door_show: boolean;
  capacity: string;
  max_per_order: string;
  sales_open: boolean;
  until_date: string; until_time: string;
  pay_note: T.L10n;
}

export const newType = (name: T.L10n = {}): PlainType => ({ ui: uid(), id: null, name, price: '', door: '', capacity: '' });

export const emptyDraft = (): Draft => ({
  id: null, status: 'draft', slug: '', slugManual: false,
  title: {}, summary: {}, description: {}, place: {}, address: {}, map_url: '',
  date: '', start: '', end: '', poster: null, poster_small: null,
  mode: 'plain', hall_id: null, layout_id: null, plan: null, zonePrice: {}, zoneDoor: {}, zoneId: {}, door_always: false, door_show: true,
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
    zoneDoor: Object.fromEntries(types.filter((t) => t.zone && t.door_price != null).map((t) => [t.zone!, String(t.door_price)])),
    door_always: e.door_always ?? false, door_show: e.door_show ?? true,
    zoneId: Object.fromEntries(types.filter((t) => t.zone).map((t) => [t.zone!, t.id])),
    types: types.filter((t) => !t.zone).map((t) => ({ ui: t.id, id: t.id, name: t.name, price: String(t.price), door: t.door_price == null ? '' : String(t.door_price), capacity: t.capacity == null ? '' : String(t.capacity) })),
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
const price = (s: string) => Math.round(Number(s.replace(',', '.') || 0) * 100) / 100;
/** Empty = the same as on the site. */
const door = (s: string | undefined) => (s?.trim() ? price(s) : null);

export function toSave(d: Draft, status = d.status): T.SaveEvent {
  const plan = d.mode === 'hall' ? d.plan : null;
  // A zone without a price isn't on sale: saved as 0 it would silently become free.
  const zones = plan ? planZones(plan).filter((z) => z.used && (d.zonePrice[z.zone.key] ?? '').trim()) : [];
  const zoneTypes: T.SaveEvent['types'] = zones.map((z) => ({
    id: d.zoneId[z.zone.key] ?? null, zone: z.zone.key, kind: z.zone.kind === 'seats' ? 'seat' : 'entry', name: z.zone.name,
    price: price(d.zonePrice[z.zone.key] ?? ''), door_price: door(d.zoneDoor[z.zone.key]), capacity: z.zone.kind === 'standing' ? z.places : null, color: z.zone.color, sort: 0,
  }));
  const plain: T.SaveEvent['types'] = d.types.map((t) => ({
    id: t.id, zone: null, kind: 'entry', name: clean(t.name), price: price(t.price), door_price: door(t.door),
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
    sales_open: d.sales_open, pay_note: clean(d.pay_note), door_always: d.door_always, door_show: d.door_show,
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
  const okPrice = (s: string) => s.trim() !== '' && Number(s.replace(',', '.')) >= 0;
  if (!whole(d.capacity)) e.capacity = 'Целое число больше нуля или пусто.';
  d.types.forEach((t) => {
    if (!tr(t.name, 'ru')) e[`type:${t.ui}`] = 'Введите название билета.';
    else if (!okPrice(t.price)) e[`type:${t.ui}`] = 'Укажите цену (0 — бесплатно).';
    else if (t.door.trim() && !okPrice(t.door)) e[`type:${t.ui}`] = 'Цена на месте: число (0 — бесплатно) или пусто.';
    else if (!whole(t.capacity)) e[`type:${t.ui}`] = 'Лимит — целое число больше нуля или пусто.';
  });
  if (d.mode === 'hall') {
    if (!d.plan) e.hall = 'Выберите зал и схему.';
    else {
      for (const z of planZones(d.plan).filter((x) => x.used)) {
        const p = d.zonePrice[z.zone.key] ?? '';
        if (p.trim() ? !okPrice(p) : live) e[`zone:${z.zone.key}`] = 'Укажите цену (0 — бесплатно).';
        const at = d.zoneDoor[z.zone.key] ?? '';
        if (at.trim() && !okPrice(at)) e[`zone:${z.zone.key}`] = 'Цена на месте: число (0 — бесплатно) или пусто.';
      }
      if (live && !planZones(d.plan).some((x) => x.places > 0) && !d.types.length) e.types = 'В схеме нет ни одного места.';
    }
  } else if (live && !d.types.length) e.types = 'Добавьте хотя бы один тип билета.';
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
