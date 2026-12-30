// The contract between the database functions, the pages and the edge function.
// Money is in shekels (number, up to 2 decimals). Times are ISO strings (UTC).
import type { Lang, PAY_METHODS } from './config';

export type L10n = Partial<Record<Lang, string>>;

// ---------- Hall plan (hall_layouts.plan, events.plan) ----------
export interface Zone {
  key: string; // stable id inside the plan, [a-z0-9]{4,12}
  kind: 'seats' | 'standing';
  name: L10n;
  color: string; // #rrggbb
}
interface ItemBase {
  id: string; // stable id inside the plan, [a-z0-9]{4,12}
  x: number; // centre of the item, plan units
  y: number;
  rot: number; // degrees, clockwise, around the centre
}
export interface RowsItem extends ItemBase {
  type: 'rows';
  zone: string;
  rows: { label: string; seats: number }[]; // first row is nearest the top before rotation
  seatStart: number; // number of the first seat in each row (usually 1)
  reverse: boolean; // number seats from the right
  gapX: number; // between seat centres (default 34)
  gapY: number; // between row centres (default 38)
  curve: number; // 0 = straight; -100..100 bends the rows into an arc
  aisles: number[]; // an empty gap after this many seats, e.g. [5, 10]; the same number twice is a gap twice as wide
  off: string[]; // seats closed for sale, by seat key
}
export interface TableItem extends ItemBase {
  type: 'table';
  zone: string;
  shape: 'round' | 'rect';
  label: string; // table number or name
  seats: number;
  w: number; // table top size (round: w = diameter)
  h: number;
  off: string[];
}
export interface StandingItem extends ItemBase {
  type: 'standing';
  zone: string;
  w: number;
  h: number;
  capacity: number;
}
export interface DecorItem extends ItemBase {
  type: 'stage' | 'bar' | 'entrance' | 'wall' | 'text';
  w: number;
  h: number;
  label: L10n;
}
/** A drawn outline: walls of the hall, a fan stage, stairs. Not made in the editor, but it can be moved, sized and deleted there. */
export interface ShapeItem extends ItemBase {
  type: 'shape';
  look: 'floor' | 'stage' | 'stairs' | 'wood' | 'dark' | 'light' | 'line'; // a line stays open, the rest are filled
  w: number;
  h: number;
  paths: [number, number][][]; // the first is the outline, the rest are lines inside; -500..500 is the whole w and h
  label: L10n;
  at?: [number, number]; // where the label stands, in the same units; the middle if not set
}
export type PlanItem = RowsItem | TableItem | StandingItem | DecorItem | ShapeItem;
export interface Plan {
  v: 1;
  w: number; // canvas size in plan units, default 1200 x 800
  h: number;
  zones: Zone[];
  items: PlanItem[];
}
// planSeats(plan) in src/lib/plan.ts turns a plan into these. The key never
// changes when an item is moved, so sold seats keep their place:
// rows `${item.id}:${rowIndex}:${seatIndex}`, table `${item.id}:${seatIndex}`.
export interface PlanSeat {
  key: string;
  item: string;
  zone: string;
  place: 'row' | 'table';
  row: string; // row label or table label
  seat: string; // seat number
  x: number;
  y: number;
  off: boolean;
}

// ---------- What visitors see ----------
export type SalesState = 'open' | 'closed' | 'soldout' | 'past' | 'cancelled';
export interface EventCard {
  source: '2m' | 'etude';
  id: string;
  slug: string; // etude events: `etude-${id}`
  title: L10n;
  summary: L10n;
  place: L10n;
  address: L10n;
  starts_at: string;
  ends_at: string | null;
  poster: string | null; // full image URL
  poster_small: string | null;
  price_from: number; // what one ticket costs now, with a running sale
  price_to: number;
  full_from?: number; // the lowest price without the sale; only from a database that has sales
  sale?: { name: L10n; off: number; ends_at: string | null } | null; // the best sale for one ticket; off = whole percent, rounded down
  state: SalesState;
}
// A sale that runs right now. Counted in price.ts, and in the same way by private.sale_lines() in the database.
export interface PublicSale {
  id: string;
  name: L10n; // may be empty
  percent: number | null; // exactly one of percent, amount (off one ticket) and price (the new price) is set
  amount: number | null;
  price: number | null;
  types: string[]; // ticket type ids; empty = all
  min_qty: number; // from this many tickets in the order; 1 = always
  per_order: number | null; // at most this many tickets of one order at the sale price
  left: number | null; // tickets left at the sale price; null = no limit; never above 100
  ends_at: string | null;
}
export interface TicketType {
  id: string;
  zone: string | null; // plan zone key, null = plain entry
  kind: 'entry' | 'seat';
  name: L10n;
  price: number;
  // Other prices the event shows: site prices to come, and the price of the desk where it is another one (at null = already on).
  later?: { at: string | null; price: number; desk: boolean }[];
  door?: boolean; // only from staff_event: this price is for the desk alone
  color: string;
  left: number | null; // null = no limit; never above 50 (then "many")
}
export interface PublicSeat {
  k: string; // seat key
  t: string; // ticket type id
  busy: boolean; // sold, held or closed
}
export interface EventFull extends EventCard {
  description: L10n;
  map_url: string;
  max_per_order: number;
  pay_note: L10n;
  plan: Plan | null;
  types: TicketType[];
  sales?: PublicSale[]; // running now, oldest first; missing with an old database
  seats: PublicSeat[];
  signup_url: string | null; // etude events: the button leads here
  next_at?: string | null; // only from staff_event: when a price at the desk changes next
}

// ---------- Ordering ----------
export interface NewOrder {
  event: string;
  lang: Lang;
  name: string;
  phone: string;
  email: string;
  doc_kind: 'tz' | 'passport';
  doc: string;
  promo?: string;
  items: { type: string; qty: number }[]; // entry tickets
  seats: string[]; // seat keys
  expect: number; // the total the page showed
  pay_by?: PayMethod; // how the buyer means to pay
  request?: string; // uuid; the same one sent again returns the same order
}
export type OrderError =
  | 'name' | 'phone' | 'email' | 'doc' // a wrong field
  | 'empty' | 'too_many' // nothing chosen / over max_per_order
  | 'seat_taken' | 'no_places' | 'closed'
  | 'promo_invalid' | 'promo_expired' | 'promo_used'
  | 'price_changed' | 'too_many_unpaid' | 'rate';
export type Result<T, E extends string = string> = ({ ok: true } & T) | { ok: false; error: E; detail?: unknown };

export interface TicketView {
  id: string;
  code: string; // what the QR holds
  short: string; // XXXX-XXXX, typed by hand when the QR can't be read
  n: number;
  type_name: L10n;
  color: string;
  place: 'row' | 'table' | null;
  row: string | null;
  seat: string | null;
  seat_key?: string | null; // the seat in the event's plan
  price: number;
  amount: number; // after the discount
  at_door?: boolean; // sold at a price for the desk alone
  paid: boolean;
  entered_at: string | null;
  status: 'valid' | 'cancelled';
}
export interface OrderView {
  id: string;
  code: string;
  token: string;
  lang: Lang;
  name: string;
  created_at: string;
  status: 'active' | 'cancelled';
  subtotal: number;
  discount: number;
  total: number;
  promo_code: string | null;
  sale_name?: L10n | null; // the sale that gave the discount
  due: number; // still to pay
  pay_by?: PayMethod | null; // what the buyer chose on the site
  can_cancel: boolean;
  event: Pick<EventCard, 'id' | 'slug' | 'title' | 'place' | 'address' | 'starts_at' | 'ends_at' | 'poster' | 'poster_small'> & {
    status: 'draft' | 'published' | 'cancelled';
    map_url: string;
    pay_note: L10n;
  };
  tickets: TicketView[];
}
export interface FoundOrder {
  token: string;
  code: string;
  title: L10n;
  starts_at: string;
  tickets: number;
  due: number;
  status: 'active' | 'cancelled';
}

// ---------- Staff ----------
export type Role = 'admin' | 'cashier' | 'controller';
export type PayMethod = (typeof PAY_METHODS)[number];
export interface StaffMe { user_id: string; name: string; role: Role; phone: string | null; email: string | null }
export interface StaffEvent {
  id: string; slug: string; title: L10n; starts_at: string; ends_at: string | null;
  status: 'published' | 'cancelled'; sold: number; paid: number; entered: number;
}
export type ScanState = 'ok' | 'unpaid' | 'used' | 'cancelled' | 'wrong_event' | 'not_found';
export interface ScanResult {
  state: ScanState; // 'ok' = just let in, the entry is already recorded
  again?: boolean; // 'ok' for a scan sent again after its first answer got lost
  ticket?: TicketView;
  order?: { id: string; code: string; name: string; phone: string; tickets: number; entered: number; due: number };
  event_title?: L10n; // for wrong_event
}
export interface StaffOrder extends Omit<OrderView, 'event' | 'can_cancel'> {
  event_id: string;
  phone: string;
  email: string;
  doc_last4: string | null;
  source: 'site' | 'staff';
  created_by_name: string | null;
  cancel_reason: string | null;
}

// ---------- Admin ----------
/** Another price from a moment on (now / the day of the event / at) in a place. Of those that have started the last one counts. */
export interface PriceRule { when: 'now' | 'day' | 'at'; at: string | null; place: 'desk' | 'site' | 'both'; show: boolean }
export interface AdminEvent {
  id: string; slug: string; status: 'draft' | 'published' | 'cancelled';
  title: L10n; summary: L10n; description: L10n; place: L10n; address: L10n; map_url: string;
  starts_at: string | null; ends_at: string | null;
  poster: string | null; poster_small: string | null;
  hall_id: string | null; layout_id: string | null; plan: Plan | null;
  capacity: number | null; max_per_order: number;
  sales_open: boolean; sales_until: string | null; pay_note: L10n;
  price_rules?: PriceRule[]; // missing with an old database
  types: { id: string; zone: string | null; kind: 'entry' | 'seat'; name: L10n; price: number; prices?: (number | null)[]; capacity: number | null; color: string; sort: number; sold: number }[]; // prices: by price_rules, null = unchanged
  sold_seats: string[]; // seat keys with a valid ticket
  stats: { sold: number; paid: number; entered: number; revenue: number; due: number };
}
// admin_sales(). Written straight to the table `sales` (without used and saved).
export interface Sale {
  id: string; event_id: string | null; // null = all events
  type_ids: string[]; // empty = all tickets
  name: L10n; percent: number | null; amount: number | null; price: number | null;
  starts_at: string | null; ends_at: string | null; // null = at once / no end
  max_tickets: number | null; min_qty: number; per_order: number | null;
  active: boolean; note: string; created_at: string;
  used: number; // valid tickets sold at the sale price
  saved: number; // how much buyers saved on them
}
// save_event(p): AdminEvent without stats / sold_* ; types without id are new;
// `seats` comes from planSeats(plan) (only for seat zones).
export interface SaveEvent extends Omit<AdminEvent, 'id' | 'types' | 'sold_seats' | 'stats'> {
  id: string | null;
  types: { id: string | null; zone: string | null; kind: 'entry' | 'seat'; name: L10n; price: number; prices: (number | null)[]; capacity: number | null; color: string; sort: number }[];
  seats: { key: string; zone: string; place: 'row' | 'table'; row: string; seat: string; off: boolean }[];
}
export interface Payment {
  id: string; order_id: string; order_code: string; order_name: string; kind: 'payment' | 'refund';
  amount: number; method: PayMethod; taken_by_name: string; note: string; created_at: string;
}
export interface EventReport {
  stats: AdminEvent['stats'];
  by_type: { name: L10n; price: number; sold: number; paid: number; entered: number; capacity: number | null }[];
  by_staff: { name: string; method: PayMethod; payments: number; refunds: number; total: number }[];
  payments: Payment[];
  orders: StaffOrder[];
}
