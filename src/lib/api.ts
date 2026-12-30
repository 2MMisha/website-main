// Every call to the database and the edge function, typed. Pages use only this.
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { APP_FN, ETUDE_KEY, ETUDE_SIGNUP, ETUDE_URL, SUPABASE_KEY, SUPABASE_URL } from './config';
import { setServerTime } from './clock';
import type * as T from './types';

async function anonRpc<R>(base: string, key: string, fn: string, args: object = {}): Promise<R> {
  const res = await fetch(`${base}/rest/v1/rpc/${fn}`, {
    method: 'POST',
    headers: { apikey: key, 'Content-Type': 'application/json' },
    body: JSON.stringify(args),
  });
  if (!res.ok) throw new Error(`${fn}: ${res.status} ${(await res.text()).slice(0, 200)}`);
  return res.json();
}
const pub = <R>(fn: string, args?: object) => anonRpc<R>(SUPABASE_URL, SUPABASE_KEY, fn, args);

// ---------- Visitors ----------
interface EtudeRow {
  id: string; title: string; titles: T.L10n; description: T.L10n; held_on: string; starts_at: string; ends_at: string;
  price: number; place: string; poster: string | null; state: string; past: boolean;
}
const ETUDE_PLACE: T.L10n = { en: 'ETUDE Dance School', ru: 'Школа танцев ETUDE', he: 'בית הספר לריקוד ETUDE' };
const ETUDE_ADDRESS: T.L10n = { en: 'Rothschild 49, Rishon LeZion', ru: 'Ротшильд 49, Ришон-ле-Цион', he: 'רוטשילד 49, ראשון לציון' };
// First full line of the description that isn't an emoji fact line.
const firstLine = (d: T.L10n): T.L10n =>
  Object.fromEntries(Object.entries(d ?? {}).map(([k, v]) => [k, (v ?? '').split('\n').map((s) => s.trim()).filter(Boolean)[0] ?? ''])) as T.L10n;

function fromEtude(e: EtudeRow): T.EventFull {
  const state: T.SalesState = e.past ? 'past' : e.state === 'open' ? 'open' : e.state === 'full' ? 'soldout' : 'closed';
  return {
    source: 'etude', id: e.id, slug: `etude-${e.id}`,
    title: Object.keys(e.titles ?? {}).length ? e.titles : { he: e.title },
    summary: firstLine(e.description), description: e.description ?? {},
    place: e.place ? { en: e.place, ru: e.place, he: e.place } : ETUDE_PLACE, address: e.place ? {} : ETUDE_ADDRESS,
    starts_at: e.starts_at, ends_at: e.ends_at, poster: e.poster, poster_small: e.poster,
    price_from: Number(e.price), price_to: Number(e.price), state,
    map_url: '', max_per_order: 1, pay_note: {}, plan: null, types: [], seats: [], signup_url: ETUDE_SIGNUP + e.id,
  };
}
export async function etudeEvents(): Promise<T.EventFull[]> {
  const rows = await anonRpc<EtudeRow[] | null>(ETUDE_URL, ETUDE_KEY, 'public_events_feed');
  return (rows ?? []).map(fromEtude);
}
export const ownEvents = () => pub<T.EventCard[]>('public_events');
/** Both sources; one failing never hides the other. Sorted by start time. */
export async function allEvents(): Promise<T.EventCard[]> {
  const [own, etude] = await Promise.allSettled([ownEvents(), etudeEvents()]);
  if (own.status === 'rejected' && etude.status === 'rejected') throw own.reason;
  return [...(own.status === 'fulfilled' ? own.value : []), ...(etude.status === 'fulfilled' ? etude.value : [])]
    .sort((a, b) => a.starts_at.localeCompare(b.starts_at));
}
type Dated = (T.EventFull & { now?: string }) | null;
function dated(found: Dated): T.EventFull | null {
  if (!found) return null;
  const { now, ...event } = found;
  setServerTime(now);
  return event;
}
export async function eventBySlug(slug: string): Promise<T.EventFull | null> {
  if (slug.startsWith('etude-')) return (await etudeEvents()).find((e) => e.slug === slug) ?? null;
  return dated(await pub<Dated>('public_event', { p_slug: slug }));
}
export const checkPromo = (event: string, code: string) =>
  pub<T.Result<{ code: string; percent: number | null; amount: number | null }, 'promo_invalid' | 'promo_expired' | 'promo_used' | 'rate'>>('check_promo', { p_event: event, p_code: code });
export const createOrder = (p: T.NewOrder) => pub<T.Result<{ token: string; code: string }, T.OrderError>>('create_order', { p });
export const orderByToken = (token: string) => pub<T.OrderView | null>('order_by_token', { p_token: token });
export const findMyTickets = (phone: string, doc: string) =>
  pub<T.Result<{ orders: T.FoundOrder[] }, 'not_found' | 'rate'>>('find_my_tickets', { p_phone: phone, p_doc: doc });
export const cancelMyOrder = (token: string) => pub<T.Result<object, 'paid' | 'late' | 'entered' | 'not_found'>>('cancel_my_order', { p_token: token });
/** One ticket (its id) or every valid ticket of the order in one file. */
export const pdfUrl = (token: string, ticketId?: string) => `${APP_FN}/pdf?t=${encodeURIComponent(token)}${ticketId ? `&n=${ticketId}` : ''}`;

// ---------- Signed-in staff ----------
let client: SupabaseClient | undefined;
/** `area` keeps the admin's and the door staff's sign-ins apart on one device. */
export function db(area: 'admin' | 'staff' = 'staff'): SupabaseClient {
  return (client ??= createClient(SUPABASE_URL, SUPABASE_KEY, { auth: { storageKey: `2m-${area}`, persistSession: true, autoRefreshToken: true, detectSessionInUrl: false } }));
}
export async function rpc<R>(fn: string, args: object = {}): Promise<R> {
  const { data, error } = await db().rpc(fn, args);
  if (error) throw new Error(error.message);
  return data as R;
}
export const staffMe = () => rpc<T.StaffMe | null>('staff_me');
export const staffEvents = () => rpc<T.StaffEvent[]>('staff_events');
/** scan = a uuid for this attempt; send the same one again when no answer came. */
export const scanTicket = (code: string, event: string, scan: string) => rpc<T.ScanResult>('scan_ticket', { p_code: code, p_event: event, p_scan: scan });
/** tickets null = everything unpaid in the order. enter = ticket id to let in at once. */
export const takePayment = (order: string, tickets: string[] | null, method: T.PayMethod, enter: string | null = null, scan: string | null = null) =>
  rpc<T.Result<{ amount: number; scan: T.ScanResult | null }, 'already_paid' | 'cancelled' | 'not_found'>>('take_payment', { p_order: order, p_tickets: tickets, p_method: method, p_enter: enter, p_scan: scan });
/** The event for a sale at the desk, with the prices of the desk. A database without them has only what visitors see. */
export const staffEvent = (slug: string) => rpc<Dated>('staff_event', { p_slug: slug }).then(dated, (e) => {
  if (/could not find the function/i.test(String(e))) return eventBySlug(slug);
  throw e;
});
export const staffFindOrders = (event: string, q: string) => rpc<T.StaffOrder[]>('staff_find_orders', { p_event: event, p_q: q });
/** Sale at the desk: the page asks for the document, email is optional; pay = take the money at once. */
export const staffCreateOrder = (p: T.NewOrder & { pay?: T.PayMethod | null }) =>
  rpc<T.Result<{ id: string; token: string; code: string }, T.OrderError>>('staff_create_order', { p });

// ---------- Admin ----------
export const adminEvents = () => rpc<T.AdminEvent[]>('admin_events'); // newest first, plan = null here
export const adminEvent = (id: string) => rpc<T.AdminEvent>('admin_event', { p_event: id });
/** Throws with a code in the message: 'type_sold:<name>', 'seat_sold:<row>-<seat>', 'slug_taken', 'no_date', 'no_title', 'no_types'. */
export const saveEvent = (p: T.SaveEvent) => rpc<{ id: string; slug: string }>('save_event', { p });
/** Throws 'has_orders' when anyone ever ordered: cancel the event instead. */
export const deleteEvent = (id: string) => rpc<null>('delete_event', { p_event: id });
export const eventReport = (id: string) => rpc<T.EventReport>('event_report', { p_event: id });
/** tickets null = the whole order. refund = how the money was given back (needed when anything was paid). */
export const cancelTickets = (order: string, tickets: string[] | null, refund: T.PayMethod | null, reason: string) =>
  rpc<T.Result<{ refunded: number }, 'refund_method' | 'not_found' | 'entered'>>('cancel_tickets', { p_order: order, p_tickets: tickets, p_refund: refund, p_reason: reason });
export const resetEntry = (ticket: string) => rpc<null>('reset_entry', { p_ticket: ticket });
/** Puts every unsent letter of coming events back in the queue; returns how many. */
export const retryMails = () => rpc<number>('retry_mails');
/** Wakes the server function, not trusting the note it left last time: it writes down which keys it has (mail and push). */
export async function checkMail(): Promise<void> {
  await fetch(`${APP_FN}/jobs`, { method: 'POST' });
  await new Promise((r) => setTimeout(r, 2500));
}
/** The day's results as a push to the admins' devices, now. */
export const pushNow = () => rpc<T.Result<object, 'no_app'>>('push_now');
export const resendTickets = (order: string) => rpc<T.Result<object, 'no_email' | 'mail_off'>>('resend_tickets', { p_order: order });
export const makePromos = (p: { count: number; prefix: string; percent: number | null; amount: number | null; event_id: string | null; valid_until: string | null; note: string }) =>
  rpc<string[]>('make_promos', { p });
/** Newest first. Fails with an old database: the function is missing. */
export const adminSales = () => rpc<T.Sale[]>('admin_sales');
// halls, hall_layouts, promo_codes, sales, settings, staff, activity: db().from(...) directly (RLS lets only the admin in).

// ---------- Edge function: sign-in and staff accounts ----------
export type StaffAction =
  | { action: 'login'; phone: string; pin: string } // -> { ok, access_token, refresh_token } | wrong | locked (detail: ISO time)
  | { action: 'setup'; token: string; password: string } // one-time link sets an admin password -> { ok, email }
  | { action: 'forgot'; email: string } // always { ok } ; mails a new one-time link when the address is an admin's
  | { action: 'create'; name: string; phone: string; role: 'cashier' | 'controller'; pin?: string } // admin -> { ok, user_id, pin }
  | { action: 'invite_admin'; name: string; email: string } // admin -> { ok, link }
  | { action: 'set_pin'; user_id: string; pin?: string } // admin -> { ok, pin }
  | { action: 'update'; user_id: string; name?: string; role?: T.Role; active?: boolean }; // admin -> { ok }
export async function staffAction<R = object>(body: StaffAction): Promise<T.Result<R>> {
  const token = body.action === 'login' || body.action === 'setup' || body.action === 'forgot' ? null : (await db().auth.getSession()).data.session?.access_token;
  const res = await fetch(`${APP_FN}/staff`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', apikey: SUPABASE_KEY, ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });
  return res.json();
}
