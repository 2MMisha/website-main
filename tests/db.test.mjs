// The money and access rules, run against the real migrations in an in-process
// Postgres (PGlite): no Docker, no Supabase project.
//   node --test tests/db.test.mjs
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { readdirSync, readFileSync } from 'node:fs';
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { deskEvent, priceOf, siteEvent, priceOrder } from '../src/lib/price.ts';

let db;
const uid = (n) => `00000000-0000-0000-0000-0000000000${String(n).padStart(2, '0')}`;
const U = { admin: uid(1), cashier: uid(2), controller: uid(3), outsider: uid(4), admin2: uid(5) };

async function run(role, sub, ip, sql, params) {
  await db.query(`select set_config('request.jwt.claims', $1, false), set_config('request.headers', $2, false)`, [
    sub ? JSON.stringify({ sub }) : '', ip ? JSON.stringify({ 'cf-connecting-ip': ip }) : '']);
  await db.exec(`set role ${role}`);
  try {
    return await db.query(sql, params);
  } finally {
    await db.exec('reset role');
    await db.query(`select set_config('request.jwt.claims', '', false), set_config('request.headers', '', false)`);
  }
}
let ipN = 0;
const nextIp = () => `10.0.${Math.floor(++ipN / 250)}.${ipN % 250}`;
/** Call a function the way the pages do; who = anon | service | a staff name. */
async function call(who, fn, args = [], ip = nextIp()) {
  const role = who === 'anon' ? 'anon' : who === 'service' ? 'service_role' : 'authenticated';
  const marks = args.map((_, i) => `$${i + 1}`).join(', ');
  const params = args.map((a) => (a && typeof a === 'object' && !Array.isArray(a) ? JSON.stringify(a) : a));
  const r = await run(role, U[who], ip, `select public.${fn}(${marks}) as r`, params);
  return r.rows[0].r;
}
const rows = async (sql, params) => (await db.query(sql, params)).rows;
const one = async (sql, params) => (await rows(sql, params))[0];
const rejects = (p, re) => assert.rejects(p, re);

const DAY = 86400e3;
const at = (days) => new Date(Date.now() + days * DAY).toISOString();
const TZ = '123456782';
let phoneN = 1000000;
const phone = () => `050${String(++phoneN).padStart(7, '0')}`;

const eventInput = (over = {}) => ({
  id: null, slug: '', status: 'published', title: { ru: 'Концерт' }, summary: {}, description: {}, place: {}, address: {},
  map_url: '', starts_at: at(30), ends_at: null, poster: null, poster_small: null, hall_id: null, layout_id: null,
  plan: null, capacity: null, max_per_order: 10, sales_open: true, sales_until: null, pay_note: {},
  types: [{ id: null, zone: null, kind: 'entry', name: { ru: 'Вход' }, price: 100, capacity: null, color: '#ffe500', sort: 0 }],
  seats: [], ...over,
});
const seatsOf = (n, zone = 'vipz') => Array.from({ length: n }, (_, i) => ({ key: `r:0:${i}`, zone, place: 'row', row: 'A', seat: String(i + 1), off: false }));
const seatType = { id: null, zone: 'vipz', kind: 'seat', name: { ru: 'VIP' }, price: 150, capacity: null, color: '#ff0000', sort: 1 };

async function makeEvent(over) {
  const saved = await call('admin', 'save_event', [eventInput(over)]);
  return call('admin', 'admin_event', [saved.id]);
}
/** The input that saves an event unchanged. */
function asInput(ev, over = {}) {
  const { sold_seats, stats, types, ...rest } = ev;
  return { ...rest, types: types.map(({ sold, ...t }) => t), seats: [], ...over };
}
const order = (ev, over = {}) => ({
  event: ev.id, lang: 'ru', name: 'Иван Петров', phone: phone(), email: 'buyer@example.com', doc_kind: 'tz', doc: TZ,
  items: [{ type: ev.types[0].id, qty: 1 }], seats: [], expect: ev.types[0].price, ...over,
});
const view = (token) => call('anon', 'order_by_token', [token]);
async function buy(ev, over) {
  const o = order(ev, over);
  const r = await call('anon', 'create_order', [o]);
  assert.equal(r.ok, true, JSON.stringify(r));
  return { ...r, input: o, view: await view(r.token) };
}
const promo = (code, extra) => db.query(
  `insert into public.promo_codes (code, percent, amount, max_uses, valid_until, event_id) values ($1, $2, $3, $4, $5, $6)`,
  [code, extra.percent ?? null, extra.amount ?? null, extra.max_uses ?? null, extra.valid_until ?? null, extra.event_id ?? null]);

before(async () => {
  db = new PGlite({ extensions: { pgcrypto } });
  await db.exec(readFileSync(new URL('./stubs.sql', import.meta.url), 'utf8'));
  const dir = new URL('../supabase/migrations/', import.meta.url);
  for (const f of readdirSync(dir).sort()) {
    if (!f.endsWith('.sql')) continue;
    await db.exec(readFileSync(new URL(f, dir), 'utf8').replace(/create extension if not exists pg_(net|cron);/g, ''));
  }
  for (const [name, id] of Object.entries(U)) await db.query('insert into auth.users values ($1, $2)', [id, `${name}@test.il`]);
  await call('service', 'staff_upsert', [U.admin, 'Admin', 'admin', null, 'admin@test.il']);
  await call('service', 'staff_upsert', [U.cashier, 'Kassa', 'cashier', '052-000-0002', null]);
  await call('service', 'staff_upsert', [U.controller, 'Door', 'controller', '052-000-0003', null]);
});

const VISITOR = ['public_events', 'public_event', 'check_promo', 'create_order', 'order_by_token', 'find_my_tickets', 'cancel_my_order'];
const STAFF = ['staff_me', 'staff_events', 'scan_ticket', 'take_payment', 'staff_find_orders', 'staff_create_order', 'admin_events',
  'admin_event', 'save_event', 'delete_event', 'event_report', 'cancel_tickets', 'reset_entry', 'resend_tickets', 'make_promos', 'retry_mails', 'push_now',
  'admin_sales', 'staff_event'];

test('anon reads no table and runs only the visitor functions', async () => {
  const tables = await rows(`select schemaname s, tablename t from pg_tables where schemaname in ('public', 'private', 'vault')`);
  for (const { s, t } of tables) await rejects(run('anon', null, null, `select * from ${s}.${t}`), /permission denied/);
  const fns = await rows(`select n.nspname s, p.proname f, has_function_privilege('anon', p.oid, 'execute') anon,
      has_function_privilege('authenticated', p.oid, 'execute') auth, p.proconfig::text cfg
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname in ('public', 'private')
      and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')`);
  for (const f of fns) {
    assert.match(f.cfg ?? '', /search_path/, `${f.f} has a fixed search_path`);
    assert.equal(f.anon, f.s === 'public' && VISITOR.includes(f.f), `anon ${f.s}.${f.f}`);
    const auth = f.s === 'public' ? VISITOR.includes(f.f) || STAFF.includes(f.f) : ['my_role', 'is_admin'].includes(f.f);
    assert.equal(f.auth, auth, `authenticated ${f.s}.${f.f}`);
  }
  await rejects(call('anon', 'staff_events'), /permission denied/);
  await rejects(call('anon', 'admin_events'), /permission denied/);
  await rejects(call('anon', 'jobs_take', [10]), /permission denied/);
  await rejects(call('admin', 'staff_login_begin', ['0520000002', '111111']), /permission denied/);
  await rejects(call('admin', 'order_for_mail', ['x']), /permission denied/);
});

test('the edge function may run everything it calls', async () => {
  const src = ['index', 'mail', 'staff', 'push'].map((f) => readFileSync(new URL(`../supabase/functions/app/${f}.ts`, import.meta.url), 'utf8')).join('');
  const used = [...new Set([...src.matchAll(/rpc(?:<.*>)?\('(\w+)'/g)].map((m) => m[1]))];
  assert.ok(used.length > 10 && used.includes('order_by_token'), used.join());
  for (const f of used) {
    const r = await one(`select bool_and(has_function_privilege('service_role', p.oid, 'execute')) ok from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = $1`, [f]);
    assert.equal(r.ok, true, f);
  }
  assert.equal((await one(`select has_table_privilege('service_role', 'public.staff', 'select') ok`)).ok, true);
});

test('each role is refused what it may not do', async () => {
  const id = uid(99);
  const adminOnly = [['admin_events', []], ['admin_event', [id]], ['save_event', [eventInput()]], ['delete_event', [id]],
    ['event_report', [id]], ['cancel_tickets', [id, null, null, '']], ['reset_entry', [id]], ['resend_tickets', [id]],
    ['make_promos', [{ count: 1, prefix: 'X', percent: 5, amount: null }]], ['admin_sales', []]];
  for (const who of ['cashier', 'controller', 'outsider']) {
    for (const [fn, args] of adminOnly) await rejects(call(who, fn, args), /forbidden/);
  }
  await rejects(call('controller', 'staff_find_orders', [id, '']), /forbidden/);
  await rejects(call('controller', 'staff_create_order', [{}]), /forbidden/);
  await rejects(call('controller', 'staff_event', ['x']), /forbidden/);
  await rejects(call('outsider', 'staff_events'), /forbidden/);
  await rejects(call('outsider', 'scan_ticket', ['x', id]), /forbidden/);
  await rejects(call('outsider', 'take_payment', [id, null, 'cash', null]), /forbidden/);
  assert.equal(await call('outsider', 'staff_me'), null);
  assert.equal((await call('controller', 'staff_me')).role, 'controller');
  assert.deepEqual((await run('authenticated', U.cashier, null, 'select * from public.orders')).rows, []);
  assert.equal((await run('authenticated', U.cashier, null, 'select user_id from public.staff')).rows.length, 1);
  await rejects(run('authenticated', U.admin, null, `update public.tickets set paid_at = now()`), /permission denied/);
});

test('a draft is invisible; publishing needs date, title and a type', async () => {
  const ev = await makeEvent({ status: 'draft', slug: 'secret-party', starts_at: null, types: [] });
  assert.equal(await call('anon', 'public_event', ['secret-party']), null);
  assert.ok(!(await call('anon', 'public_events')).some((e) => e.id === ev.id));
  assert.equal((await call('anon', 'create_order', [{ ...order({ id: ev.id, types: [{ id: ev.id, price: 0 }] }) }])).error, 'closed');
  await rejects(call('admin', 'save_event', [asInput(ev, { status: 'published' })]), /no_date/);
  await rejects(call('admin', 'save_event', [asInput(ev, { status: 'published', starts_at: at(3), title: { ru: ' ' } })]), /no_title/);
  await rejects(call('admin', 'save_event', [asInput(ev, { status: 'published', starts_at: at(3) })]), /no_types/);
  await rejects(call('admin', 'save_event', [eventInput({ slug: 'secret-party' })]), /slug_taken/);
});

test('public shapes and the order view', async () => {
  const ev = await makeEvent({ slug: 'shapes', capacity: 80, types: [...eventInput().types, seatType], seats: seatsOf(3) });
  const full = await call('anon', 'public_event', ['shapes']);
  assert.equal(full.state, 'open');
  assert.equal(full.signup_url, null);
  assert.equal(full.price_from, 100);
  assert.equal(full.price_to, 150);
  assert.deepEqual(full.types.map((t) => t.left), [50, 3]);
  assert.deepEqual(full.seats.map((s) => s.busy), [false, false, false]);
  assert.ok(full.pay_note.ru.includes('Bit'));
  const card = (await call('anon', 'public_events')).find((e) => e.id === ev.id);
  assert.deepEqual(Object.keys(card).sort(), ['address', 'ends_at', 'id', 'place', 'poster', 'poster_small', 'price_from', 'price_to',
    'full_from', 'sale', 'slug', 'source', 'starts_at', 'state', 'summary', 'title'].sort());

  const o = await buy(ev, { seats: ['r:0:1'], expect: 250, phone: '+972 (0)54-111-2233' });
  assert.match(o.token, /^[0-9a-f]{40}$/);
  assert.match(o.code, /^2M-[2-9A-HJKMNP-TV-Z]{6}$/);
  const [entry, seat] = o.view.tickets;
  assert.match(entry.code, /^2M1\.[2-9A-Z]{26}$/);
  assert.match(entry.short, /^[2-9A-Z]{4}-[2-9A-Z]{4}$/);
  assert.deepEqual([entry.n, entry.place, entry.row, seat.n, seat.place, seat.row, seat.seat], [1, null, null, 2, 'row', 'A', '2']);
  assert.equal(o.view.due, 250);
  assert.equal(o.view.can_cancel, true);
  assert.equal((await one('select phone from public.orders where token = $1', [o.token])).phone, '972541112233');
  assert.deepEqual((await call('anon', 'public_event', ['shapes'])).seats.map((s) => s.busy), [false, true, false]);
  const text = JSON.stringify(o.view);
  for (const secret of [TZ, 'buyer@example.com', '972541112233', 'doc_', 'phone', 'email']) assert.ok(!text.includes(secret), secret);

  const staffJson = JSON.stringify([await call('admin', 'event_report', [ev.id]), await call('cashier', 'staff_find_orders', [ev.id, '054-111']),
    await call('service', 'order_for_mail', [o.token]), await call('admin', 'admin_events')]);
  const { doc_hash } = await one('select doc_hash from public.orders where token = $1', [o.token]);
  assert.equal(doc_hash.length, 64);
  for (const secret of [TZ, doc_hash, 'doc_hash']) assert.ok(!staffJson.includes(secret));
  assert.ok(staffJson.includes('"doc_last4":"6782"'));
  assert.ok(!JSON.stringify(await rows('select action, actor_name, details from public.activity')).match(/972|example\.com|6782/));
});

test('field checks', async () => {
  const ev = await makeEvent({ max_per_order: 3 });
  const err = async (over) => (await call('anon', 'create_order', [order(ev, over)])).error;
  assert.equal(await err({ name: 'a' }), 'name');
  assert.equal(await err({ phone: '12' }), 'phone');
  assert.equal(await err({ email: '' }), 'email');
  assert.equal(await err({ email: 'a@b' }), 'email');
  assert.equal(await err({ doc: '123456789' }), 'doc');
  assert.equal(await err({ doc: '000000000' }), 'doc');
  assert.equal(await err({ doc_kind: 'passport', doc: 'AB1' }), 'doc');
  assert.equal(await err({ items: [] }), 'empty');
  assert.equal(await err({ items: [{ type: ev.types[0].id, qty: 1.5 }] }), 'empty');
  assert.equal(await err({ items: [{ type: ev.types[0].id, qty: -1 }] }), 'empty');
  assert.equal(await err({ items: [{ type: ev.types[0].id, qty: 2 }, { type: ev.types[0].id, qty: 2 }], expect: 400 }), 'too_many');
  assert.equal(await err({ items: [{ type: uid(9), qty: 1 }] }), 'no_places');
  assert.equal(await err({ event: 'nonsense' }), 'closed');
  assert.equal(await err({ expect: 99 }), 'price_changed');
  assert.equal(await err({ expect: null }), 'price_changed');
  assert.equal((await one('select count(*)::int n from public.orders where event_id = $1', [ev.id])).n, 0);
});

test('a seat is sold once; capacity holds', async () => {
  const ev = await makeEvent({ capacity: 3, types: [{ ...eventInput().types[0], capacity: 2 }, seatType], seats: seatsOf(4) });
  const [entry, vip] = ev.types;
  const first = await buy(ev, { items: [], seats: ['r:0:0'], expect: 150 });
  const again = await call('anon', 'create_order', [order(ev, { items: [], seats: ['r:0:0'], expect: 150 })]);
  assert.deepEqual([again.error, again.detail], ['seat_taken', 'r:0:0']);
  for (const seats of [['r:0:1', 'r:0:1'], ['nope']]) {
    assert.equal((await call('anon', 'create_order', [order(ev, { items: [], seats, expect: 300 })])).error, 'seat_taken');
  }
  assert.equal((await call('anon', 'create_order', [order(ev, { items: [{ type: vip.id, qty: 1 }], expect: 150 })])).error, 'no_places');
  // the index has the last word
  await rejects(db.query(`insert into public.tickets (order_id, event_id, type_id, seat_id, price, amount, code, short)
    select order_id, event_id, type_id, seat_id, 1, 1, 'dup', 'dup' from public.tickets where code = $1`, [first.view.tickets[0].code]), /tickets_one_per_seat/);
  // type capacity, then event capacity
  assert.equal((await call('anon', 'create_order', [order(ev, { items: [{ type: entry.id, qty: 3 }], expect: 300 })])).error, 'no_places');
  await buy(ev, { items: [{ type: entry.id, qty: 2 }], expect: 200 });
  assert.equal((await call('anon', 'create_order', [order(ev, { items: [], seats: ['r:0:2'], expect: 150 })])).error, 'no_places');
  assert.equal((await call('cashier', 'staff_create_order', [order(ev, { items: [], seats: ['r:0:2'], expect: null })])).error, 'no_places');
  const full = await call('anon', 'public_event', [ev.slug]);
  assert.equal(full.state, 'soldout');
  assert.deepEqual(full.types.map((t) => t.left), [0, 0]);
});

test('closed sales: visitors are refused, staff sell until the event is past', async () => {
  const ev = await makeEvent({ sales_open: false });
  assert.equal((await call('anon', 'create_order', [order(ev)])).error, 'closed');
  const r = await call('cashier', 'staff_create_order', [{ ...order(ev), email: '', doc: '', doc_kind: undefined, expect: null, pay: 'cash' }]);
  assert.equal(r.ok, true, JSON.stringify(r));
  const v = await view(r.token);
  assert.deepEqual([v.due, v.tickets[0].paid, v.can_cancel], [0, true, false]);
  const found = (await call('cashier', 'staff_find_orders', [ev.id, v.tickets[0].short.toLowerCase()]))[0];
  assert.deepEqual([found.source, found.created_by_name, found.doc_last4], ['staff', 'Kassa', null]);
  assert.equal((await call('cashier', 'staff_find_orders', [ev.id, v.code])).length, 1);
  assert.equal((await call('cashier', 'staff_find_orders', [ev.id, 'петров'])).length, 1);
  assert.equal((await call('cashier', 'staff_find_orders', [ev.id, ''])).length, 1);
  assert.equal((await call('cashier', 'staff_find_orders', [ev.id, '%'])).length, 0);
  await db.query(`update public.events set starts_at = now() - interval '2 days' where id = $1`, [ev.id]);
  assert.equal((await call('cashier', 'staff_create_order', [order(ev)])).error, 'closed');
});

test('promo codes: percent, shekels, exact sums, limits', async () => {
  const ev = await makeEvent({ types: [{ ...eventInput().types[0], price: 33.33 }, { ...eventInput().types[0], name: { en: 'b' }, price: 10, sort: 1 }] });
  const [a, b] = ev.types;
  await promo('THIRD', { percent: 33.33 });
  await promo('TEN', { amount: 10 });
  await promo('HUGE', { amount: 1000 });
  await promo('ONCE', { percent: 50, max_uses: 1 });
  await promo('OLD', { percent: 50, valid_until: at(-1) });
  await promo('OTHER', { percent: 50, event_id: (await makeEvent()).id });
  const items = [{ type: a.id, qty: 3 }, { type: b.id, qty: 1 }];
  const agorot = (n) => Math.round(n * 100);
  for (const [code, total] of [['THIRD', 73.33], ['TEN', 99.99], ['HUGE', 0]]) {
    const o = await buy(ev, { items, promo: ` ${code.toLowerCase()} `, expect: total });
    assert.equal(o.view.total, total);
    assert.equal(o.view.subtotal, 109.99);
    assert.equal(o.view.tickets.reduce((s, t) => s + agorot(t.amount), 0), agorot(total), code);
    assert.ok(o.view.tickets.every((t) => t.amount >= 0 && t.amount <= t.price));
    if (!total) assert.ok(o.view.tickets.every((t) => t.paid) && o.view.due === 0);
  }
  const tryPromo = async (code) => (await call('anon', 'check_promo', [ev.id, code])).error;
  assert.deepEqual(await call('anon', 'check_promo', [ev.id, 'once']), { ok: true, code: 'ONCE', percent: 50, amount: null });
  const first = await buy(ev, { promo: 'ONCE', expect: 16.66 });
  assert.equal(await tryPromo('ONCE'), 'promo_used');
  assert.equal((await call('anon', 'create_order', [order(ev, { promo: 'ONCE', expect: 16.66 })])).error, 'promo_used');
  await call('anon', 'cancel_my_order', [first.token]);
  assert.equal(await tryPromo('ONCE'), undefined);
  assert.equal(await tryPromo('OLD'), 'promo_expired');
  assert.equal(await tryPromo('OTHER'), 'promo_invalid');
  assert.equal(await tryPromo('NOSUCH'), 'promo_invalid');
  for (let i = 0; i < 30; i++) await call('anon', 'check_promo', [ev.id, 'x'], '9.9.9.9');
  assert.equal((await call('anon', 'check_promo', [ev.id, 'once'], '9.9.9.9')).error, 'rate');

  const codes = await call('admin', 'make_promos', [{ count: 20, prefix: 'vip', percent: null, amount: 5, event_id: ev.id, valid_until: null, note: 'n' }]);
  assert.equal(new Set(codes).size, 20);
  assert.match(codes[0], /^VIP-[2-9A-Z]{6}$/);
});

test('at most 3 unpaid orders per phone and event; order rate limits', async () => {
  const ev = await makeEvent();
  const p = phone();
  const orders = [];
  for (let i = 0; i < 3; i++) orders.push(await buy(ev, { phone: p }));
  assert.equal((await call('anon', 'create_order', [order(ev, { phone: p })])).error, 'too_many_unpaid');
  await call('cashier', 'take_payment', [orders[0].view.id, null, 'bit', null]);
  for (let i = 0; i < 3; i++) {
    const o = await buy(ev, { phone: p });
    await call('cashier', 'take_payment', [o.view.id, null, 'bit', null]);
  }
  assert.equal((await call('anon', 'create_order', [order(ev, { phone: p })])).error, 'rate');
  for (let i = 0; i < 40; i++) await call('anon', 'create_order', [order(ev, { name: '' })], '8.8.8.8');
  assert.equal((await call('anon', 'create_order', [order(ev)], '8.8.8.8')).error, 'rate');
});

test('the same request sent twice is one order', async () => {
  const ev = await makeEvent();
  const o = order(ev, { request: '11111111-2222-4333-8444-555555555555' });
  const first = await call('anon', 'create_order', [o]);
  assert.deepEqual(await call('anon', 'create_order', [o]), first);
  assert.deepEqual(Object.keys(first).sort(), ['code', 'ok', 'token']);
  assert.equal((await one('select count(*)::int as n from public.orders where event_id = $1', [ev.id])).n, 1);
  // Somebody else's phone with the same id gets no token.
  await assert.rejects(call('anon', 'create_order', [{ ...o, phone: phone() }]));
  const sale = { ...order(ev), request: '11111111-2222-4333-8444-666666666666', pay: 'cash' };
  const a = await call('cashier', 'staff_create_order', [sale]);
  assert.equal((await call('cashier', 'staff_create_order', [sale])).token, a.token);
  assert.equal((await one('select count(*)::int as n from public.payments where event_id = $1', [ev.id])).n, 1);
});

test('pay one ticket, then the rest; scanning', async () => {
  const ev = await makeEvent();
  const other = await makeEvent();
  const o = await buy(ev, { items: [{ type: ev.types[0].id, qty: 3 }], expect: 300 });
  const [t1, t2, t3] = o.view.tickets;
  const scan = (code, event = ev.id, id = null) => call('controller', 'scan_ticket', [code, event, id]);

  let s = await scan(t1.code);
  assert.deepEqual([s.state, s.order.due, s.order.tickets, s.order.entered], ['unpaid', 300, 3, 0]);
  assert.equal((await one('select entered_at from public.tickets where id = $1', [t1.id])).entered_at, null);

  let p = await call('controller', 'take_payment', [o.view.id, [t1.id], 'cash', t1.id]);
  assert.deepEqual([p.ok, p.amount, p.scan.state, p.scan.order.due], [true, 100, 'ok', 200]);
  assert.equal((await scan(t1.code)).state, 'used');
  assert.equal((await call('controller', 'take_payment', [o.view.id, [t1.id], 'cash', null])).error, 'already_paid');
  assert.equal((await rows(`select 1 from public.mail_outbox where order_id = $1 and kind = 'paid'`, [o.view.id])).length, 0);
  p = await call('cashier', 'take_payment', [o.view.id, null, 'cheque', null]);
  assert.deepEqual([p.amount, p.scan], [200, null]);
  assert.equal((await rows(`select 1 from public.mail_outbox where order_id = $1 and kind = 'paid'`, [o.view.id])).length, 1);
  assert.equal((await call('cashier', 'take_payment', [o.view.id, null, 'cheque', null])).error, 'already_paid');

  assert.equal((await scan(t2.code, other.id)).state, 'wrong_event');
  assert.equal((await scan(t2.code, other.id)).event_title.ru, 'Концерт');
  assert.equal((await scan(t2.short, other.id)).state, 'not_found');
  assert.equal((await scan(` ${t2.short.replace('-', ' ').toLowerCase()} `)).state, 'ok');
  assert.equal((await scan(t2.short.replace('-', ''))).state, 'used');
  assert.equal((await scan('2M1.NOTATICKET')).state, 'not_found');

  await call('admin', 'reset_entry', [t2.id]);
  assert.equal((await scan(t2.code)).state, 'ok');
  assert.equal((await call('admin', 'cancel_tickets', [o.view.id, [t2.id], 'cash', 'x'])).error, 'entered');
  // The very same scan sent again after a lost answer is not a second entry; any other scan is.
  const id = crypto.randomUUID();
  s = await scan(t3.code, ev.id, id);
  assert.deepEqual([s.state, s.again], ['ok', false]);
  s = await scan(t3.code, ev.id, id);
  assert.deepEqual([s.state, s.again], ['ok', true]);
  assert.equal((await scan(t3.code, ev.id, crypto.randomUUID())).state, 'used');
  assert.equal((await scan(t3.code)).state, 'used');
  assert.equal((await rows(`select 1 from public.activity where ticket_id = $1 and action = 'enter'`, [t3.id])).length, 1);
  await call('admin', 'reset_entry', [t3.id]);
  assert.equal((await scan(t3.code, ev.id, id)).again, false);
  await call('admin', 'reset_entry', [t3.id]);
  await call('admin', 'cancel_tickets', [o.view.id, [t3.id], 'cash', 'x']);
  assert.equal((await scan(t3.code)).state, 'cancelled');

  const se = (await call('controller', 'staff_events')).find((e) => e.id === ev.id);
  assert.deepEqual([se.sold, se.paid, se.entered], [2, 2, 2]);
});

test('refund, cancel and the report', async () => {
  const ev = await makeEvent();
  const o = await buy(ev, { items: [{ type: ev.types[0].id, qty: 3 }], expect: 300 });
  const [t1, t2] = o.view.tickets;
  await call('cashier', 'take_payment', [o.view.id, [t1.id, t2.id], 'cash', null]);
  assert.equal((await call('admin', 'cancel_tickets', [o.view.id, [t1.id], null, ''])).error, 'refund_method');
  assert.deepEqual(await call('admin', 'cancel_tickets', [o.view.id, [t1.id], 'bit', 'sick']), { ok: true, refunded: 100 });
  let v = await view(o.token);
  assert.deepEqual([v.status, v.total, v.due], ['active', 300, 100]);
  assert.equal((await call('admin', 'cancel_tickets', [o.view.id, [t1.id], 'bit', ''])).error, 'not_found');

  let rep = await call('admin', 'event_report', [ev.id]);
  assert.deepEqual(rep.stats, { sold: 2, paid: 1, entered: 0, revenue: 100, due: 100 });
  assert.deepEqual(rep.by_staff.map((r) => [r.name, r.method, r.payments, r.refunds, r.total]),
    [['Admin', 'bit', 0, 100, -100], ['Kassa', 'cash', 200, 0, 200]]);
  assert.deepEqual([rep.payments.length, rep.orders.length, rep.by_type[0].sold], [2, 1, 2]);

  assert.deepEqual(await call('admin', 'cancel_tickets', [o.view.id, null, 'cash', 'all']), { ok: true, refunded: 100 });
  v = await view(o.token);
  assert.deepEqual([v.status, v.total, v.due, v.can_cancel], ['cancelled', 300, 0, false]);
  rep = await call('admin', 'event_report', [ev.id]);
  assert.deepEqual(rep.stats, { sold: 0, paid: 0, entered: 0, revenue: 0, due: 0 });
  assert.equal((await rows(`select 1 from public.mail_outbox where order_id = $1 and kind = 'cancelled'`, [o.view.id])).length, 1);
  await rejects(call('admin', 'delete_event', [ev.id]), /has_orders/);
});

test('the buyer cancels only an unpaid order before the start', async () => {
  const ev = await makeEvent();
  const cancel = (t) => call('anon', 'cancel_my_order', [t]);
  const a = await buy(ev);
  assert.deepEqual(await cancel(a.token), { ok: true });
  assert.equal((await view(a.token)).status, 'cancelled');
  assert.equal((await cancel('nope')).error, 'not_found');
  const b = await buy(ev);
  await call('cashier', 'take_payment', [b.view.id, null, 'cash', null]);
  assert.equal((await cancel(b.token)).error, 'paid');
  await call('controller', 'scan_ticket', [b.view.tickets[0].code, ev.id]);
  assert.equal((await cancel(b.token)).error, 'entered');
  const c = await buy(ev);
  await db.query(`update public.events set starts_at = now() - interval '1 minute' where id = $1`, [ev.id]);
  assert.equal((await cancel(c.token)).error, 'late');
  assert.equal((await view(c.token)).can_cancel, false);
});

test('find my tickets: phone and document, one answer for every mistake, rate limits', async () => {
  const ev = await makeEvent();
  const p = phone();
  await buy(ev, { phone: p });
  await buy(ev, { phone: p, doc_kind: 'passport', doc: 'ab-1234567' });
  const find = (a, b, ip) => call('anon', 'find_my_tickets', [a, b], ip);
  const ok = await find(p, TZ);
  assert.equal(ok.ok, true);
  assert.deepEqual([ok.orders.length, ok.orders[0].tickets, ok.orders[0].due, ok.orders[0].status], [1, 1, 100, 'active']);
  assert.equal((await find(p, 'AB1234567')).orders.length, 1);
  for (const [a, b] of [[p, '000000018'], [phone(), TZ], ['', TZ], [p, '']]) assert.deepEqual(await find(a, b), { ok: false, error: 'not_found' });
  for (let i = 0; i < 2; i++) await find(p, 'WRONG1');
  assert.equal((await find(p, TZ)).error, 'rate'); // 6 per phone
  for (let i = 0; i < 10; i++) await find(phone(), TZ, '7.7.7.7');
  assert.equal((await find(phone(), TZ, '7.7.7.7')).error, 'rate');
});

test('save_event guards sold seats and types', async () => {
  const ev = await makeEvent({ types: [...eventInput().types, seatType], seats: seatsOf(3) });
  const [entry, vip] = ev.types;
  const o = await buy(ev, { seats: ['r:0:0'], expect: 250 });
  const input = (over) => asInput(ev, { seats: seatsOf(3), ...over });
  const current = await call('admin', 'admin_event', [ev.id]);
  assert.deepEqual([current.sold_seats, current.types.map((t) => t.sold)], [['r:0:0'], [1, 1]]);

  await rejects(call('admin', 'save_event', [input({ seats: seatsOf(3).slice(1), title: { ru: 'Новое' } })]), /seat_sold:A-1/);
  await rejects(call('admin', 'save_event', [input({ types: [input().types[1]] })]), /type_sold:Вход/);
  await rejects(call('admin', 'save_event', [input({ types: [input().types[0]] })]), /type_sold:VIP/);
  assert.equal((await call('admin', 'admin_event', [ev.id])).title.ru, 'Концерт'); // nothing half-saved

  // a sold seat keeps its row, number and zone
  const change = (over) => seatsOf(3).map((s, i) => (i === 0 ? { ...s, ...over } : s));
  await rejects(call('admin', 'save_event', [input({ seats: change({ row: 'B' }) })]), /seat_sold:A-1/);
  await rejects(call('admin', 'save_event', [input({ seats: change({ seat: '9' }) })]), /seat_sold:A-1/);
  await rejects(call('admin', 'save_event', [input({ types: [...input().types, { ...seatType, zone: 'balc', sort: 2 }], seats: change({ zone: 'balc' }) })]), /seat_sold:A-1/);
  // an unsold one may change
  await call('admin', 'save_event', [input({ seats: seatsOf(3).map((s, i) => (i === 2 ? { ...s, row: 'B' } : s)) })]);

  const off = seatsOf(2).map((s, i) => ({ ...s, off: i === 0 }));
  await call('admin', 'save_event', [input({ seats: off })]);
  assert.deepEqual((await call('anon', 'public_event', [ev.slug])).seats.map((s) => [s.k, s.busy]), [['r:0:0', true], ['r:0:1', false]]);

  // after cancelling, the types can go; they stay hidden behind the old tickets
  await call('anon', 'cancel_my_order', [o.token]);
  await call('admin', 'save_event', [input({ types: [{ ...input().types[0], id: null, name: { ru: 'Новый' } }], seats: [] })]);
  const after = await call('admin', 'admin_event', [ev.id]);
  assert.deepEqual(after.types.map((t) => t.name.ru), ['Новый']);
  assert.equal((await call('anon', 'public_event', [ev.slug])).seats.length, 0);
  assert.equal((await view(o.token)).tickets.length, 2);
  assert.equal((await call('anon', 'create_order', [order(after, { items: [{ type: entry.id, qty: 1 }] })])).error, 'no_places');
  assert.equal((await call('anon', 'create_order', [order(after, { items: [], seats: ['r:0:1'] })])).error, 'seat_taken');
  assert.equal((await one('select count(*)::int n from public.ticket_types where id in ($1, $2) and removed', [entry.id, vip.id])).n, 2);

  const spare = await makeEvent();
  await call('admin', 'delete_event', [spare.id]);
  assert.equal(await call('anon', 'public_event', [spare.slug]), null);
});

test('staff PIN: lock after 5 tries, limit per address', async () => {
  const begin = (pin, ip = '1.1.1.1', p = '052-000-0002') => call('service', 'staff_login_begin', [p, pin, ip]);
  const ok = await begin('123456');
  assert.equal(ok.state, 'ok');
  assert.equal(ok.user_id, U.cashier);
  assert.equal(ok.email, 'cashier@test.il');
  assert.equal(ok.password, await call('service', 'staff_pin_password', [U.cashier, '123456']));
  assert.match(ok.password, /^[0-9a-f]{64}$/);
  await call('service', 'staff_login_ok', [U.cashier]);
  for (let i = 0; i < 5; i++) assert.equal((await begin('000000')).state, 'ok', `try ${i + 1} is still checked`);
  const locked = await begin('123456');
  assert.equal(locked.state, 'locked');
  assert.ok(Date.parse(locked.until) > Date.now() + 14 * 60e3);
  await db.query(`update private.staff_pin set locked_until = now() - interval '1 second'`);
  assert.equal((await begin('123456')).state, 'ok');
  assert.equal((await begin('123456', '1.1.1.1', '0529999999')).state, 'wrong');
  assert.equal((await begin('abc', '1.1.1.1', '0520000003')).state, 'wrong');
  for (let i = 0; i < 30; i++) await begin('1', '2.2.2.2', '0529999999');
  assert.equal((await begin('123456', '2.2.2.2', '052-000-0003')).state, 'locked');
});

test('the last admin stays; setup links work once', async () => {
  await rejects(call('service', 'staff_update', [U.admin, null, 'cashier', null]), /last_admin/);
  await rejects(call('service', 'staff_update', [U.admin, null, null, false]), /last_admin/);
  await rejects(call('service', 'staff_upsert', [U.outsider, 'X', 'cashier', '052-000-0002', null]), /phone_taken/);
  await call('service', 'staff_upsert', [U.admin2, 'Second', 'admin', null, 'b@test.il']);
  await call('service', 'staff_update', [U.admin2, null, null, false]);
  assert.equal(await call('service', 'staff_role', [U.admin2]), null);
  await rejects(call('admin2', 'admin_events'), /forbidden/);
  assert.equal(await call('service', 'staff_role', [U.admin]), 'admin');

  await call('service', 'setup_link_make', ['A@b.il', 'A', 'hash1']);
  assert.deepEqual(await call('service', 'setup_link_use', ['hash1']), { email: 'a@b.il', name: 'A' });
  assert.equal(await call('service', 'setup_link_use', ['hash1']), null);
  await call('service', 'setup_link_make', ['a@b.il', 'A', 'hash2']);
  await db.query(`update private.setup_links set expires_at = now() - interval '1 day' where token_hash = 'hash2'`);
  assert.equal(await call('service', 'setup_link_use', ['hash2']), null);
});

test('mail jobs, pings, rebuild and timed jobs', async () => {
  await db.query(`update public.mail_outbox set status = 'sent'`);
  const ev = await makeEvent();
  await db.query('insert into net.broken values (true)');
  const o = await buy(ev); // a dead network never fails an order
  await db.query('delete from net.broken');
  const jobs = await call('service', 'jobs_take', [10]);
  assert.deepEqual(jobs.map((j) => [j.kind, j.recipient, j.order_token, j.tries]),
    [['tickets', 'buyer@example.com', o.token, 1]]); // no letter to the owner
  assert.deepEqual(await call('service', 'jobs_take', [10]), []);
  await call('service', 'jobs_done', [jobs[0].id, true, null]);
  assert.deepEqual((await rows('select status from public.mail_outbox where order_id = $1 order by id', [o.view.id])).map((r) => r.status), ['sent']);
  const [c] = await rows(`insert into public.mail_outbox (kind, order_id, recipient) values ('paid', $1, 'x@y.il') returning id`, [o.view.id]);
  await call('service', 'jobs_off', [c.id]);
  assert.equal((await one('select status from public.mail_outbox where id = $1', [c.id])).status, 'off');

  assert.equal((await call('admin', 'resend_tickets', [o.view.id])).error, 'mail_off');
  await call('service', 'set_ready', [true, null]);
  assert.deepEqual(await call('admin', 'resend_tickets', [o.view.id]), { ok: true });
  for (let i = 1; i <= 5; i++) {
    const [j] = await call('service', 'jobs_take', [10]);
    assert.equal(j.tries, i);
    await call('service', 'jobs_done', [j.id, false, 'boom']);
  }
  assert.deepEqual(await call('service', 'jobs_take', [10]), []);

  await db.query('update private.site_rebuild set changed_at = null, asked_at = null');
  assert.equal(await call('service', 'rebuild_take'), false);
  await call('admin', 'save_event', [asInput(ev)]);
  assert.equal(await call('service', 'rebuild_take'), false, 'nothing visible changed');
  await call('admin', 'save_event', [asInput(ev, { title: { en: 'New' } })]);
  assert.equal(await call('service', 'rebuild_take'), true);
  assert.equal(await call('service', 'rebuild_take'), false);
  await call('service', 'rebuild_done', ['ok']);

  await db.query(`update private.site_rebuild set asked_at = now()`);
  await db.query('delete from net.calls');
  await db.exec('select private.tick()');
  assert.equal((await rows('select * from net.calls')).length, 0);
  for (const { command } of await rows('select command from cron.job')) await db.exec(command);
  const calls = await rows('select url from net.calls');
  assert.deepEqual(calls.map((c) => c.url), ['https://nzcrrizkbvyettkvzxfv.supabase.co/functions/v1/app/jobs']); // the nightly rebuild mark
});

test('ways to pay: no cards, the wish of the buyer is kept, a repeated order does not change it', async () => {
  const ev = await makeEvent({ slug: 'ways' });
  const o = await buy(ev, { pay_by: 'bit' });
  assert.equal(o.view.pay_by, 'bit');
  assert.equal((await buy(ev, {})).view.pay_by, null);
  assert.equal((await buy(ev, { pay_by: 'card' })).view.pay_by, null);
  const [found] = await call('cashier', 'staff_find_orders', [ev.id, o.view.code]);
  assert.equal(found.pay_by, 'bit');
  await rejects(call('cashier', 'take_payment', [o.view.id, null, 'card', null]), /bad_method/);
  assert.equal((await call('cashier', 'take_payment', [o.view.id, null, 'cheque', null])).ok, true);
  const input = order(ev, { pay_by: 'cash', request: '7d1f2f0e-0f0f-4c1c-9b0a-0a0a0a0a0a0a' });
  const first = await call('anon', 'create_order', [input]);
  const again = await call('anon', 'create_order', [{ ...input, pay_by: 'transfer' }]);
  assert.equal(again.token, first.token);
  assert.equal((await view(first.token)).pay_by, 'cash');
  assert.deepEqual(Object.keys(first).sort(), ['code', 'ok', 'token']);
});

test('the admin sends the letters that did not go out', async () => {
  const ev = await makeEvent({ slug: 'letters' });
  const o = await buy(ev, {});
  await db.query(`update public.mail_outbox set status = 'off'`);
  await db.query(`update public.mail_outbox set status = 'failed', tries = 5, error = 'resend 403 validation_error' where order_id = $1`, [o.view.id]);
  await rejects(call('cashier', 'retry_mails'), /not_allowed|denied|forbidden/);
  assert.ok((await call('admin', 'retry_mails')) >= 1);
  const [m] = await rows(`select status, tries, error from public.mail_outbox where order_id = $1 and kind = 'tickets'`, [o.view.id]);
  assert.deepEqual(m, { status: 'new', tries: 0, error: null });
});

test('the payments migration can run again and keeps a text changed by hand', async () => {
  const sql = readFileSync(new URL('../supabase/migrations/20261229020000_payments_mail.sql', import.meta.url), 'utf8');
  await db.query(`update public.settings set pay_note = '{"ru":"мой текст"}' where id = 1`);
  await db.exec(sql);
  assert.equal((await one('select pay_note from public.settings where id = 1')).pay_note.ru, 'мой текст');
});

const APP = '0f8b1c2d-1111-4222-8333-944455556666';
const PUSH_SQL = '20261229130000_push.sql';
/** 23:01 Israel time, so many days from today. */
const night = (day, time = '23:01') => db.query(
  `select private.daily_summary((((now() at time zone 'Asia/Jerusalem')::date + $1::int) + $2::time) at time zone 'Asia/Jerusalem')`, [day, time]);
const israel = async (day, time) => (await one(
  `select (((now() at time zone 'Asia/Jerusalem')::date + $1::int) + $2::time) at time zone 'Asia/Jerusalem' t`, [day, time])).t.toISOString();
const pushes = () => rows('select * from public.push_outbox order by id');
const setApp = (id) => db.query('update public.settings set push_app_id = $1 where id = 1', [id]);

test('one push a day with the results, also without sales, only when an event is ahead', async () => {
  await db.query('delete from public.push_outbox');
  await setApp(APP);
  // Far ahead, where no event of another test is.
  await db.query('update private.day_summary set till = null');
  await night(1000);
  await makeEvent({ slug: 'push-draft', status: 'draft', starts_at: at(1100) });
  const gone = await makeEvent({ slug: 'push-gone', starts_at: at(1100) });
  await db.query(`update public.events set status = 'cancelled' where id = $1`, [gone.id]);
  await night(1001);
  assert.equal((await pushes()).length, 0, 'no upcoming published event');
  await makeEvent({ slug: 'push-far', title: { ru: 'Дальний' }, starts_at: at(1100) });
  await night(1002, '22:01');
  assert.equal((await pushes()).length, 0, '22:00 is too early');
  await db.query('delete from net.calls');
  await night(1002);
  await night(1002);
  assert.equal((await pushes()).length, 1, 'one a night, also without sales');
  assert.equal((await rows('select * from net.calls')).length, 1, 'the edge function is woken');
  await db.query('delete from net.calls');
  await db.exec('select private.tick()');
  assert.equal((await rows('select * from net.calls')).length, 1, 'the tick sees a waiting push');
  const [quiet] = await call('service', 'push_take', [10]);
  const far = quiet.summary.events.find((e) => e.title.ru === 'Дальний');
  assert.deepEqual([far.tickets, far.amount, far.total], [0, 0, 0]);
  assert.deepEqual([quiet.summary.money, quiet.summary.cancelled], [[], 0]);
  await call('service', 'push_done', [quiet.id, true, null]);
  assert.equal((await pushes())[0].status, 'sent');
  assert.equal((await rows(`select 1 from public.mail_outbox where kind = 'summary' and status <> 'off'`)).length, 0);

  await setApp('');
  await night(1003);
  assert.equal((await pushes()).length, 1, 'nothing without an app id');
  assert.equal((await call('admin', 'push_now')).error, 'no_app');
  await setApp(APP);
});

test('the numbers of the day', async () => {
  await db.query('delete from public.push_outbox');
  await setApp(APP);
  await db.query('update private.day_summary set till = now()'); // what the other tests sold is over
  const tonight = await makeEvent({ slug: 'push-tonight', title: { ru: 'Вечер' }, starts_at: await israel(3, '20:00') });
  const later = await makeEvent({ slug: 'push-later', title: { ru: 'Позже' }, starts_at: at(60) });
  await night(2);
  await db.query('update private.day_summary set till = now()');
  const [from, to] = [(await one('select till from private.day_summary')).till, await israel(2, '23:00')];
  const sum = async (till = to) => (await one('select private.summary_json($1, $2) s', [from, till])).s;
  const after = await israel(3, '23:00'); // the event of tonight has begun
  const waiting = async () => [(await sum()).waiting, (await sum(after)).waiting];
  const before = await waiting();

  const two = (ev) => ({ items: [{ type: ev.types[0].id, qty: 2 }], expect: 200 });
  await buy(tonight, { pay_by: 'bit', ...two(tonight) });
  const b = await buy(tonight, { pay_by: 'cash' });
  const c = await buy(tonight, { pay_by: 'transfer' });
  const d = await buy(tonight, {});
  await buy(later, { pay_by: 'bit', ...two(later) });
  await buy(later, { pay_by: 'cash' });
  await call('cashier', 'take_payment', [b.view.id, null, 'cash', null]);
  await call('cashier', 'take_payment', [d.view.id, null, 'bit', null]);
  await call('admin', 'cancel_tickets', [d.view.id, null, 'bit', '']); // paid and given back: no sum
  await call('anon', 'cancel_my_order', [c.token]);

  // Bit and transfer orders still due, of events that start after the span: two now, one once tonight's began.
  assert.deepEqual(await waiting(), [before[0] + 2, before[1] + 1]);
  await db.query('delete from public.push_outbox');
  await db.query('update private.day_summary set till = now()');
  await night(3); // the evening of the event, after it began
  const [job] = await call('service', 'push_take', [10]);
  const mine = (s) => s.events.filter((e) => ['Вечер', 'Позже'].includes(e.title.ru)).map((e) => [e.title.ru, e.tickets, e.amount, e.total]);
  assert.deepEqual(mine(job.summary), [['Вечер', 0, 0, 3], ['Позже', 0, 0, 3]]);
  const s = await sum(); // the span with the sales
  assert.deepEqual(mine(s), [['Вечер', 3, 300, 3], ['Позже', 3, 300, 3]]);
  assert.deepEqual([s.money, s.cancelled], [[{ method: 'cash', amount: 100 }], 2]);
  const starts = s.events.map((e) => Date.parse(e.starts_at));
  assert.deepEqual(starts, [...starts].sort((x, y) => x - y));
  const text = JSON.stringify([s, job]);
  for (const secret of ['Иван', 'Петров', b.input.phone.slice(1), 'buyer@example.com', 'phone', '"name"']) assert.ok(!text.includes(secret), secret);
  await call('service', 'push_done', [job.id, true, null]);
  await night(4);
  const [next] = await call('service', 'push_take', [10]);
  assert.deepEqual(mine(next.summary), [['Позже', 0, 0, 3]]); // yesterday's event is gone
  await call('service', 'push_off', [next.id]);
  assert.equal((await pushes()).at(-1).status, 'off');
});

test('push: who gets it, who may do what, retries, settings', async () => {
  await db.query('delete from public.push_outbox');
  await setApp(APP);
  await db.query('update private.day_summary set till = null');
  await call('service', 'staff_upsert', [U.admin2, 'Second', 'admin', null, 'admin2@test.il']);
  await db.query('update public.staff set active = false where user_id = $1', [U.admin2]);
  assert.deepEqual(await call('admin', 'push_now'), { ok: true });
  assert.equal((await one('select till from private.day_summary')).till, null);
  let [j] = await call('service', 'push_take', [10]);
  const { data } = (await pushes())[0];
  assert.equal(Date.parse(data.to) - Date.parse(data.from), DAY);
  assert.deepEqual([j.app_id, j.tries], [APP, 1]);
  assert.match(j.key, /^[0-9a-f-]{36}$/);
  const admins = (await rows(`select user_id from public.staff where role = 'admin' and active order by user_id`)).map((r) => r.user_id);
  assert.deepEqual(j.to, admins);
  assert.ok(j.to.includes(U.admin) && !j.to.includes(U.admin2) && !j.to.includes(U.cashier));
  assert.deepEqual(await call('service', 'push_take', [10]), []);
  await db.query(`update public.push_outbox set taken_at = now() - interval '6 minutes'`); // stuck
  [j] = await call('service', 'push_take', [10]);
  assert.equal(j.tries, 2);
  await call('service', 'push_done', [j.id, false, 'boom']);
  for (let i = 3; i <= 5; i++) {
    [j] = await call('service', 'push_take', [10]);
    assert.equal(j.tries, i);
    await call('service', 'push_done', [j.id, false, 'boom']);
  }
  assert.deepEqual(await call('service', 'push_take', [10]), []);
  assert.deepEqual([(await pushes())[0].status, (await pushes())[0].error], ['failed', 'boom']);

  await rejects(call('cashier', 'push_now'), /forbidden/);
  await rejects(call('anon', 'push_now'), /denied/);
  await rejects(call('service', 'push_now'), /denied/);
  for (const who of ['admin', 'cashier', 'anon']) {
    await rejects(call(who, 'push_take', [10]), /denied/);
    await rejects(call(who, 'push_done', [j.id, true, null]), /denied/);
    await rejects(call(who, 'push_off', [j.id]), /denied/);
    await rejects(call(who, 'set_ready', [true, true, true]), /denied/);
  }
  const as = (who, sql) => run(who === 'anon' ? 'anon' : 'authenticated', U[who], null, sql);
  assert.equal((await as('admin', 'select id from public.push_outbox')).rows.length, 1);
  assert.equal((await as('cashier', 'select id from public.push_outbox')).rows.length, 0);
  await rejects(as('anon', 'select id from public.push_outbox'), /permission denied/);
  await rejects(as('admin', `insert into public.push_outbox (data) values ('{}')`), /permission denied/);
  await rejects(as('admin', `update public.push_outbox set status = 'new'`), /permission denied/);
  await rejects(as('admin', 'delete from public.push_outbox'), /permission denied/);

  await as('admin', `update public.settings set push_app_id = '', pay_note = pay_note where id = 1`);
  await as('admin', `update public.settings set push_app_id = '${APP}' where id = 1`);
  for (const bad of ['abc', APP.toUpperCase(), `${APP} `]) {
    await rejects(as('admin', `update public.settings set push_app_id = '${bad}' where id = 1`), /settings_push_app_id_check/);
  }
  await rejects(as('admin', 'update public.settings set push_ready = true where id = 1'), /permission denied/);
  await as('cashier', `update public.settings set push_app_id = '' where id = 1`); // no row for a cashier
  assert.equal((await one('select push_app_id from public.settings')).push_app_id, APP);

  const flags = () => one('select mail_ready m, rebuild_ready r, push_ready p from public.settings');
  const named = (args) => run('service_role', null, null, `select public.set_ready(${args})`);
  await named('p_mail => true, p_rebuild => false, p_push => true');
  assert.deepEqual(await flags(), { m: true, r: false, p: true });
  await named('p_mail => false, p_rebuild => true'); // the call with two arguments
  assert.deepEqual(await flags(), { m: false, r: true, p: true });
  await named('p_mail => null, p_rebuild => null, p_push => false');
  assert.deepEqual(await flags(), { m: false, r: true, p: false });
});

test('the push migration runs twice over the older ones, keeps the app id and every letter row', async () => {
  const main = db;
  db = new PGlite({ extensions: { pgcrypto } });
  try {
    await db.exec(readFileSync(new URL('./stubs.sql', import.meta.url), 'utf8'));
    const dir = new URL('../supabase/migrations/', import.meta.url);
    const load = (f) => db.exec(readFileSync(new URL(f, dir), 'utf8').replace(/create extension if not exists pg_(net|cron);/g, ''));
    for (const f of readdirSync(dir).sort()) if (f.endsWith('.sql') && f < PUSH_SQL) await load(f);
    await db.exec(`insert into public.mail_outbox (kind, recipient, data) values ('summary', 'o@test.il', '{}');
      insert into public.mail_outbox (kind, recipient, data, status) values ('summary', 'o@test.il', '{}', 'sent')`);
    await load(PUSH_SQL);
    await setApp(APP);
    await load(PUSH_SQL);
    assert.equal((await one('select push_app_id from public.settings')).push_app_id, APP);
    assert.deepEqual((await rows('select status from public.mail_outbox order by id')).map((r) => r.status), ['off', 'sent']);
    assert.equal((await rows(`select 1 from information_schema.columns where table_name = 'settings' and column_name = 'notify_email'`)).length, 0);
    assert.deepEqual(await rows(`select proname, pronargs from pg_proc where proname in ('set_ready', 'summary_now')`), [{ proname: 'set_ready', pronargs: 3 }]);
  } finally {
    await db.close();
    db = main;
  }
});

// ---------- Sales ----------
const SALES_SQL = '20261229230000_sales.sql';
const sqlFile = (f) => readFileSync(new URL(`../supabase/migrations/${f}`, import.meta.url), 'utf8').replace(/create extension if not exists pg_(net|cron);/g, '');
/** Written the way the admin page does it. */
async function addSale(more = {}) {
  const row = { percent: more.amount == null && more.price == null ? 20 : null, ...more };
  const cols = Object.keys(row);
  const r = await run('authenticated', U.admin, null,
    `insert into public.sales (${cols.join(', ')}) values (${cols.map((_, i) => `$${i + 1}`).join(', ')}) returning id`,
    cols.map((c) => (c === 'name' ? JSON.stringify(row[c]) : row[c])));
  return r.rows[0].id;
}
const noSales = () => db.query('delete from public.sales');
const full = (ev) => call('anon', 'public_event', [ev.slug]);
const saleTickets = (ev, n, expect, over = {}) => ({ items: [{ type: ev.types[0].id, qty: n }], expect, ...over });
const amounts = (o) => o.view.tickets.map((t) => t.amount);
const sums = (o) => [o.view.subtotal, o.view.discount, o.view.total];
const usedOf = async (id) => (await call('admin', 'admin_sales')).find((s) => s.id === id).used;

test('sales: the migration runs again (and after the payments file was run again)', async () => {
  await db.exec(sqlFile(SALES_SQL));
  await db.exec(sqlFile(SALES_SQL));
  assert.deepEqual(await rows(`select schedule, command from cron.job where name = '2m-sales'`),
    [{ schedule: '* * * * *', command: 'select private.sale_tick()' }]);
});

test('sales: percent, shekels off, a new price; the order keeps them', async () => {
  await noSales();
  const ev = await makeEvent({ slug: 'sale-kinds' });
  for (const [how, cost] of [[{ percent: 12.5 }, 87.5], [{ amount: 30 }, 70], [{ amount: 500 }, 0], [{ price: 60 }, 60]]) {
    await noSales();
    const id = await addSale({ ...how, name: { ru: 'Весна' }, event_id: ev.id });
    const card = (await call('anon', 'public_events')).find((e) => e.id === ev.id);
    assert.deepEqual([card.price_from, card.price_to, card.full_from], [cost, cost, 100]);
    assert.deepEqual(card.sale, { name: { ru: 'Весна' }, off: Math.floor(100 - cost), ends_at: null });
    const o = await buy(ev, saleTickets(ev, 2, cost * 2));
    assert.deepEqual(sums(o), [200, 200 - cost * 2, cost * 2]);
    assert.deepEqual(amounts(o), [cost, cost]);
    assert.deepEqual(o.view.tickets.map((t) => [t.price, t.paid]), [[100, cost === 0], [100, cost === 0]]);
    assert.deepEqual([o.view.sale_name, o.view.promo_code, o.view.due], [{ ru: 'Весна' }, null, cost * 2]);
    const [s] = await call('admin', 'admin_sales');
    assert.deepEqual([s.id, s.used, s.saved, s.event_id, s.type_ids], [id, 2, 200 - cost * 2, ev.id, []]);
    const [found] = await call('cashier', 'staff_find_orders', [ev.id, o.view.code]);
    assert.deepEqual(found.sale_name, { ru: 'Весна' });
  }
  await noSales();
  const plain = await buy(ev, {});
  assert.equal(plain.view.sale_name, null);
  assert.equal((await one('select count(*)::int n from public.tickets where event_id = $1 and sale_id is not null', [ev.id])).n, 0);
  await rejects(addSale({ percent: 10, amount: 5 }), /sales_check/);
  await rejects(addSale({ percent: 101 }), /percent/);
  await rejects(addSale({ starts_at: at(2), ends_at: at(1) }), /sales_check/);
  await rejects(addSale({ min_qty: 0 }), /min_qty/);
});

test('sales: a limited number of tickets, and a cancelled one gives its place back', async () => {
  await noSales();
  const ev = await makeEvent({ slug: 'sale-limit' });
  const id = await addSale({ percent: 50, max_tickets: 3, event_id: ev.id });
  const first = await buy(ev, saleTickets(ev, 2, 100));
  assert.equal((await full(ev)).sales[0].left, 1);
  const second = await buy(ev, saleTickets(ev, 2, 150)); // only one of the two is left
  assert.deepEqual(amounts(second), [50, 100]);
  assert.deepEqual(second.view.sale_name, {});
  assert.equal(await usedOf(id), 3);
  const sold = await full(ev);
  assert.deepEqual([sold.sales, sold.price_from, sold.sale], [[], 100, null]);
  assert.equal((await buy(ev, {})).view.total, 100);
  await call('anon', 'cancel_my_order', [first.token]);
  assert.equal(await usedOf(id), 1);
  assert.equal((await full(ev)).sales[0].left, 2);
  await run('authenticated', U.admin, null, 'update public.sales set max_tickets = 500 where id = $1', [id]);
  assert.equal((await full(ev)).sales[0].left, 100);
});

test('sales: time window, size of the order, per order, ticket type', async () => {
  await noSales();
  const ev = await makeEvent({ slug: 'sale-rules', types: [eventInput().types[0], seatType], seats: seatsOf(8) });
  const [entry, vip] = ev.types;
  await addSale({ starts_at: at(1) });
  await addSale({ ends_at: at(-1) });
  await addSale({ active: false });
  assert.deepEqual((await full(ev)).sales, []);
  assert.equal((await buy(ev, {})).view.total, 100);

  await noSales();
  await addSale({ starts_at: at(-1), ends_at: at(1), min_qty: 3 });
  assert.equal((await full(ev)).price_from, 100, 'a price tag is for one ticket');
  assert.equal((await buy(ev, saleTickets(ev, 2, 200))).view.total, 200);
  assert.equal((await buy(ev, saleTickets(ev, 3, 240))).view.total, 240);

  await noSales();
  await addSale({ percent: 50, per_order: 2 });
  assert.equal((await full(ev)).price_from, 50);
  assert.deepEqual(amounts(await buy(ev, saleTickets(ev, 3, 200))), [50, 50, 100]);

  await noSales();
  await addSale({ percent: 10, type_ids: [vip.id], event_id: ev.id });
  const f = await full(ev);
  assert.deepEqual([f.price_from, f.price_to, f.full_from, f.sale.off, f.sales[0].types], [100, 135, 100, 10, [vip.id]]);
  const o = await buy(ev, saleTickets(ev, 1, 235, { seats: ['r:0:0'] }));
  assert.deepEqual(amounts(o), [100, 135]);
  // a sale of types of another event is not this event's business
  await noSales();
  await addSale({ type_ids: [uid(9)] });
  assert.deepEqual((await full(ev)).sales, []);
  assert.equal((await buy(ev, saleTickets(ev, 1, 100))).view.total, 100);
  assert.equal(entry.price, 100);
});

test('sales: one for all events shares its limit', async () => {
  await noSales();
  const a = await makeEvent({ slug: 'sale-all-a' });
  const b = await makeEvent({ slug: 'sale-all-b' });
  const id = await addSale({ amount: 40, max_tickets: 3 });
  await buy(a, saleTickets(a, 2, 120));
  const o = await buy(b, saleTickets(b, 2, 160));
  assert.deepEqual(amounts(o), [60, 100]);
  assert.equal(await usedOf(id), 3);
  assert.deepEqual([(await full(a)).sales, (await full(b)).sales], [[], []]);
});

test('sales: against a promo code the better one counts', async () => {
  await noSales();
  const ev = await makeEvent({ slug: 'sale-promo' });
  await addSale({ percent: 20, event_id: ev.id, name: { ru: 'Скидка' } });
  await promo('BIG-30', { percent: 30, max_uses: 1 });
  await promo('SMALL-10', { percent: 10, max_uses: 1 });
  await promo('SAME-20', { amount: 40, max_uses: 1 });
  await promo('OLD-99', { percent: 99, valid_until: at(-1) });
  for (const code of ['SMALL-10', 'SMALL-10', 'SAME-20']) {
    const o = await buy(ev, saleTickets(ev, 2, 160, { promo: code }));
    assert.deepEqual([o.view.total, o.view.promo_code, o.view.sale_name], [160, null, { ru: 'Скидка' }], code);
  }
  assert.equal((await one(`select count(*)::int n from public.orders o join public.promo_codes c on c.id = o.promo_id where c.code in ('SMALL-10', 'SAME-20')`)).n, 0);
  const big = await buy(ev, saleTickets(ev, 2, 140, { promo: 'big-30' }));
  assert.deepEqual([big.view.total, big.view.promo_code, big.view.sale_name, amounts(big)], [140, 'BIG-30', null, [70, 70]]);
  assert.equal((await one('select count(*)::int n from public.tickets t join public.orders o on o.id = t.order_id where o.token = $1 and t.sale_id is not null', [big.token])).n, 0);
  const err = async (code) => (await call('anon', 'create_order', [order(ev, { expect: 80, promo: code })])).error;
  assert.deepEqual([await err('BIG-30'), await err('OLD-99'), await err('NOPE-1')], ['promo_used', 'promo_expired', 'promo_invalid']);
});

test('sales: a wrong sum is told the right one; staff orders get the sale; 100% gives paid tickets', async () => {
  await noSales();
  const ev = await makeEvent({ slug: 'sale-staff' });
  await addSale({ percent: 25, event_id: ev.id });
  const r = await call('anon', 'create_order', [order(ev, saleTickets(ev, 2, 200))]);
  assert.deepEqual([r.error, r.detail], ['price_changed', 150]);
  const s = await call('cashier', 'staff_create_order', [order(ev, saleTickets(ev, 2, undefined, { pay: 'cash' }))]);
  assert.equal(s.ok, true, JSON.stringify(s));
  const v = await view(s.token);
  assert.deepEqual([v.total, v.due, v.tickets.map((t) => t.amount)], [150, 0, [75, 75]]);
  await noSales();
  await addSale({ percent: 100, event_id: ev.id });
  const free = await buy(ev, saleTickets(ev, 2, 0, { pay_by: 'bit' }));
  assert.deepEqual([free.view.total, free.view.due, free.view.pay_by, free.view.tickets.map((t) => t.paid)], [0, 0, null, [true, true]]);
});

test('sales: what visitors see, and who may touch the table', async () => {
  await noSales();
  const ev = await makeEvent({ slug: 'sale-eyes' });
  const id = await addSale({ percent: 15, name: { en: 'Now' }, note: 'SECRET-NOTE', max_tickets: 500, per_order: 4, event_id: ev.id, ends_at: at(2), created_at: at(-2) });
  const older = await addSale({ amount: 5, created_at: at(-3) });
  await addSale({ percent: 90, name: { en: 'SOON' }, starts_at: at(1) });
  const f = await full(ev);
  assert.deepEqual(f.sales.map((s) => s.id), [older, id]);
  assert.deepEqual(Object.keys(f.sales[1]).sort(), ['amount', 'ends_at', 'id', 'left', 'min_qty', 'name', 'per_order', 'percent', 'price', 'types']);
  assert.deepEqual([f.sales[1].percent, f.sales[1].left, f.sales[1].per_order, f.sales[0].amount, f.sales[0].left], [15, 100, 4, 5, null]);
  assert.equal(f.sale.off, 15);
  const text = JSON.stringify([f, await call('anon', 'public_events')]);
  for (const secret of ['SECRET-NOTE', 'SOON', '"used"', '"saved"', 'max_tickets', 'starts_at":"' + at(1).slice(0, 10)]) assert.ok(!text.includes(secret), secret);

  const as = (who, sql) => run(who === 'anon' ? 'anon' : 'authenticated', U[who], null, sql);
  await rejects(as('anon', 'select * from public.sales'), /permission denied/);
  await rejects(as('anon', 'insert into public.sales (percent) values (50)'), /permission denied/);
  await rejects(as('anon', 'delete from public.sales'), /permission denied/);
  await rejects(call('anon', 'admin_sales'), /permission denied/);
  await rejects(call('cashier', 'admin_sales'), /forbidden/);
  assert.equal((await as('cashier', 'select * from public.sales')).rows.length, 0);
  await rejects(as('cashier', 'insert into public.sales (percent) values (50)'), /row-level security/);
  await as('cashier', 'update public.sales set active = false');
  await as('cashier', 'delete from public.sales');
  assert.equal((await one('select count(*)::int n from public.sales where active')).n, 3);
  assert.equal((await as('admin', 'select * from public.sales')).rows.length, 3);
  assert.deepEqual((await call('admin', 'admin_sales')).map((s) => s.note), ['', 'SECRET-NOTE', '']);

  // over or called off: no sales shown
  await db.query(`update public.events set status = 'cancelled' where id = $1`, [ev.id]);
  const off = await full(ev);
  assert.deepEqual([off.sales, off.sale, off.price_from], [[], null, 100]);
});

test('sales: the site is rebuilt on a change and once when one starts or ends', async () => {
  const changed = async () => (await one('select changed_at::text t from private.site_rebuild')).t;
  const past = () => db.query(`update private.site_rebuild set changed_at = now() - interval '1 hour'`);
  const tick = async () => { const a = await changed(); await db.exec('select private.sale_tick()'); return a !== await changed(); };
  const forget = () => db.query('update private.site_rebuild set changed_at = null');
  const minute = (n) => new Date(Date.now() + n * 60e3).toISOString();
  await noSales();
  for (const act of [
    () => addSale({ starts_at: minute(60) }),
    () => run('authenticated', U.admin, null, 'update public.sales set percent = 30'),
    () => run('authenticated', U.admin, null, 'delete from public.sales'),
  ]) {
    await forget();
    await act();
    assert.notEqual(await changed(), null);
  }
  for (const span of [{ starts_at: minute(-1) }, { ends_at: minute(-1) }]) {
    await noSales();
    await addSale(span);
    await past();
    assert.equal(await tick(), true);
    assert.equal(await tick(), false);
  }
  await noSales();
  await addSale({ starts_at: minute(-120) }); // long before the last change
  await addSale({ starts_at: minute(60), ends_at: minute(120) }); // not yet
  await addSale({ starts_at: minute(-1), active: false });
  await past();
  assert.equal(await tick(), false);
  await forget();
  assert.equal(await tick(), true);
  assert.equal(await tick(), false);
  await noSales();
  await forget();
  assert.equal(await tick(), false);
});

test('sales: the database and price.ts count the same', async () => {
  await noSales();
  const types = [33.33, 99.99, 150.5, 0].map((price, i) => ({ id: null, zone: null, kind: 'entry', name: { ru: `T${i}` }, price, capacity: null, color: '#ffe500', sort: i }));
  const ev = await makeEvent({ slug: 'sale-cross', types: [...types, { ...seatType, price: 77.77, sort: 4 }], seats: seatsOf(900) });
  let seed = 7;
  const rnd = (n) => Math.floor((seed = (seed * 48271) % 2147483647) / 2147483647 * n);
  const pick = (a) => a[rnd(a.length)];
  const codes = [null, null, null, 'X-P5', 'X-P35', 'X-P125', 'X-A7', 'X-A200'];
  for (const c of codes.filter(Boolean)) await promo(c, c[2] === 'P' ? { percent: c === 'X-P125' ? 12.5 : +c.slice(3) } : { amount: +c.slice(3) });
  const promos = Object.fromEntries((await rows(`select code, percent::float8, amount::float8 from public.promo_codes where code like 'X-%'`)).map((r) => [r.code, r]));
  let seat = 0, bySale = 0, byPromo = 0, limited = 0;
  for (let n = 0; n < 200; n++) {
    if (n % 8 === 0) {
      await noSales();
      for (let i = rnd(5); i >= 0; i--) {
        const how = pick([{ percent: pick([5, 12.5, 33.33, 50, 100, 0.01]) }, { amount: pick([0.5, 10, 33.33, 120]) }, { price: pick([0, 20, 66.66, 99.99]) }]);
        await addSale({ ...how, type_ids: rnd(3) ? [] : ev.types.filter(() => rnd(2)).map((t) => t.id), min_qty: pick([1, 1, 1, 2, 4]),
          per_order: pick([null, null, 1, 2, 5]), max_tickets: pick([null, null, 1, 3, 7, 20]), event_id: rnd(2) ? ev.id : null });
      }
    }
    const f = await full(ev);
    const qty = f.types.slice(0, 4).map(() => pick([0, 0, 1, 2, 3]));
    const seats = [];
    for (let i = pick([0, 0, 1, 2]); i > 0 || qty.every((q) => !q) && !seats.length; i--) seats.push(`r:0:${seat++}`);
    const vip = f.types[4];
    const lines = [...f.types.slice(0, 4).flatMap((t, i) => Array(qty[i]).fill({ type: t.id, price: t.price })),
      ...seats.map(() => ({ type: vip.id, price: vip.price }))].slice(0, 100);
    if (lines.length > ev.max_per_order) continue;
    const code = pick(codes);
    const want = priceOrder(lines, f.sales, code ? promos[code] : null, Date.now());
    const o = await buy(ev, { items: f.types.slice(0, 4).map((t, i) => ({ type: t.id, qty: qty[i] })).filter((x) => x.qty), seats, promo: code, expect: want.total });
    const where = `cart ${n}: ${JSON.stringify([lines.map((l) => l.price), f.sales, code])}`;
    assert.deepEqual(sums(o), [want.subtotal, want.discount, want.total], where);
    const got = await rows(`select t.amount::float8 amount, t.sale_id sale from public.tickets t join public.orders o on o.id = t.order_id where o.token = $1 order by t.n`, [o.token]);
    if (want.by === 'promo') {
      byPromo++;
      assert.deepEqual(got.map((t) => t.sale), lines.map(() => null), where);
      assert.equal(Math.round(got.reduce((a, t) => a + t.amount * 100, 0)), Math.round(want.total * 100), where);
    } else {
      bySale += want.by === 'sale';
      limited += (f.sales ?? []).some((s) => s.left !== null && s.left < lines.length);
      assert.deepEqual(got, want.lines.map((l) => ({ amount: l.amount, sale: l.sale })), where);
    }
  }
  assert.ok(bySale > 60 && byPromo > 15 && limited > 10, `${bySale} ${byPromo} ${limited}`);
  const over = await rows(`select s.id from public.sales s where s.max_tickets < (select count(*) from public.tickets t where t.sale_id = s.id and t.status = 'valid')`);
  assert.deepEqual(over, []);
  await noSales();
});

test('sales: loads without the push file, which still loads afterwards', async () => {
  const main = db;
  db = new PGlite({ extensions: { pgcrypto } });
  try {
    await db.exec(readFileSync(new URL('./stubs.sql', import.meta.url), 'utf8'));
    const files = readdirSync(new URL('../supabase/migrations/', import.meta.url)).filter((f) => f.endsWith('.sql')).sort();
    for (const f of files.filter((f) => f !== PUSH_SQL)) await db.exec(sqlFile(f));
    await db.exec(sqlFile(SALES_SQL));
    await db.query('insert into auth.users values ($1, $2)', [U.admin, 'admin@test.il']);
    await call('service', 'staff_upsert', [U.admin, 'Admin', 'admin', null, 'admin@test.il']);
    const ev = await makeEvent({ slug: 'no-push' });
    await addSale({ event_id: ev.id });
    assert.equal((await buy(ev, { expect: 80 })).view.total, 80);
    await db.exec(sqlFile(PUSH_SQL));
    await db.exec(sqlFile(SALES_SQL));
    assert.equal((await buy(ev, { expect: 80 })).view.total, 80);
    assert.equal((await call('admin', 'admin_sales'))[0].used, 2);
    await db.exec('select private.tick(); select private.sale_tick()');
  } finally {
    await db.close();
    db = main;
  }
});

// ---------- Prices by time and place ----------
const PRICES_SQL = '20261230180000_prices.sql';
const hours = (n) => new Date(Date.now() + n * 3600_000).toISOString();
const rule = (over = {}) => ({ when: 'now', at: null, place: 'desk', show: true, ...over });
/** Three types: two entry tickets and a seat, each with its price for every rule. */
const withPrices = (a, seat, c) => [{ ...eventInput().types[0], prices: a }, { ...seatType, prices: seat }, { ...eventInput().types[0], name: { ru: 'Третий' }, price: 80, prices: c, sort: 2 }];
const priceEvent = (slug, rules, a, seat, c, over = {}) => makeEvent({ slug, types: withPrices(a, seat, c), seats: seatsOf(6), price_rules: rules, ...over });
const desk = (ev) => call('cashier', 'staff_event', [ev.slug]);
const sell = async (ev, over) => {
  const r = await call('cashier', 'staff_create_order', [order(ev, { expect: undefined, ...over })]);
  assert.equal(r.ok, true, JSON.stringify(r));
  return { ...r, view: await view(r.token) };
};
const cost = (o) => o.view.tickets.map((t) => [t.price, t.amount, t.at_door]);
const setRules = (ev, rules) => db.query('update public.events set price_rules = $2 where id = $1', [ev.id, JSON.stringify(rules)]);

test('prices: the migration runs again after the sales file and keeps what is set', async () => {
  const rules = [rule({ show: false }), rule({ when: 'at', at: '2027-01-25T00:00:00+02:00', place: 'both' })];
  const ev = await priceEvent('price-again', rules, [120, 110], [130, null], [null, '90.555']);
  await db.exec(sqlFile(SALES_SQL));
  await db.exec(sqlFile(PRICES_SQL));
  await db.exec(sqlFile(PRICES_SQL));
  const again = await call('admin', 'admin_event', [ev.id]);
  assert.deepEqual(again.types.map((t) => t.prices), [[120, 110], [130, null], [null, 90.56]]);
  assert.deepEqual(again.price_rules.map((r) => [r.when, r.at && new Date(r.at).toISOString(), r.place, r.show]), [['now', null, 'desk', false], ['at', '2027-01-24T22:00:00.000Z', 'both', true]]);
});

test('prices: one price at the door from the first version becomes a rule', async () => {
  const ev = await priceEvent('price-first', [], [], [], []);
  const none = await makeEvent({ slug: 'price-first-none' });
  await db.exec(`alter table public.ticket_types add column door_price numeric; alter table public.events add column door_always boolean not null default false, add column door_show boolean not null default true`);
  await db.query('update public.ticket_types set door_price = price + 20 where event_id = $1 and sort < 2', [ev.id]);
  await db.query('update public.events set door_show = false where id = $1', [ev.id]);
  await db.exec(sqlFile(PRICES_SQL));
  const now = await call('admin', 'admin_event', [ev.id]);
  assert.deepEqual([now.price_rules, now.types.map((t) => t.prices)], [[{ at: null, when: 'day', place: 'desk', show: false }], [[120], [170], []]]);
  assert.deepEqual((await call('admin', 'admin_event', [none.id])).price_rules, []);
  assert.equal((await one(`select count(*)::int n from information_schema.columns where column_name in ('door_price', 'door_always', 'door_show')`)).n, 0);
});

test('prices: dearer or cheaper at the desk, the site price stays for visitors', async () => {
  await noSales();
  const ev = await priceEvent('price-desk', [rule()], [120], [130], [null]);
  const [a, , c] = ev.types.map((t) => t.id);
  const items = [{ type: a, qty: 1 }, { type: c, qty: 1 }];
  const site = await buy(ev, { items, seats: ['r:0:0'], expect: 330 });
  assert.deepEqual(cost(site), [[100, 100, false], [80, 80, false], [150, 150, false]]);
  const o = await sell(ev, { items, seats: ['r:0:1'], expect: 330, pay: 'cash' });
  assert.deepEqual(cost(o), [[120, 120, true], [80, 80, false], [130, 130, true]]);
  assert.deepEqual([sums(o), o.view.due], [[330, 0, 330], 0]);
  assert.equal((await one('select amount::float8 a from public.payments where order_id = $1', [o.id])).a, 330);
  // the page's own sum must be the right one
  const wrong = await call('cashier', 'staff_create_order', [order(ev, { items: [{ type: a, qty: 1 }], expect: 100 })]);
  assert.deepEqual([wrong.error, wrong.detail], ['price_changed', 120]);
  // a visitor cannot ask for the price of the desk
  const sly = await call('anon', 'create_order', [order(ev, { seats: ['r:0:2'], items: [], expect: 130, door: true, at_door: true, desk: true })]);
  assert.deepEqual([sly.error, sly.detail], ['price_changed', 150]);
  const found = (await call('admin', 'event_report', [ev.id])).orders.find((x) => x.id === o.id);
  assert.deepEqual(found.tickets.map((t) => t.at_door), [true, false, true]);
});

test('prices: from a time on, on the site, at the desk or both', async () => {
  await noSales();
  const ev = await priceEvent('price-time', [rule()], [110], [160], [null]);
  const both = async () => [cost(await buy(ev, { expect: (await full(ev)).types[0].price }))[0], cost(await sell(ev, {}))[0]];
  const at = (h, place) => setRules(ev, [rule({ when: 'at', at: hours(h), place })]);
  const was = [100, 100, false], is = [110, 110, false];
  await at(1, 'both');
  assert.deepEqual(await both(), [was, was]);
  await at(-1, 'both');
  assert.deepEqual(await both(), [is, is]);
  await at(-1, 'site');
  assert.deepEqual(await both(), [is, was]);
  await at(-1, 'desk');
  assert.deepEqual(await both(), [was, [110, 110, true]]);
  // the gallery card and the page tell the price of now
  await at(-1, 'site');
  const card = (await call('anon', 'public_events')).find((e) => e.id === ev.id);
  assert.deepEqual([card.price_from, card.price_to], [80, 160]);
  assert.deepEqual((await full(ev)).types.map((t) => [t.price, t.later]), [[110, []], [160, []], [80, []]]);
  const late = await call('anon', 'create_order', [order(ev, { expect: 100 })]);
  assert.deepEqual([late.error, late.detail], ['price_changed', 110]);
});

test('prices: of several the one that started last counts', async () => {
  const ev = await priceEvent('price-many', [rule(), rule(), rule()], [110, 120, 130], [null, null, null], [null, 90, null]);
  const now = async () => [(await full(ev)).types.map((t) => t.price), (await desk(ev)).types.map((t) => t.price)];
  const at = (h, place) => rule({ when: 'at', at: hours(h), place });
  await setRules(ev, [at(-1, 'both'), at(-3, 'both'), at(-2, 'desk')]);
  assert.deepEqual(await now(), [[110, 150, 90], [110, 150, 90]]);
  await setRules(ev, [at(-3, 'both'), at(-2, 'both'), at(-1, 'desk')]);
  assert.deepEqual(await now(), [[120, 150, 90], [130, 150, 90]]);
  // together: the one for this place alone, then the later in the list
  const t = hours(-1), same = (place) => rule({ when: 'at', at: t, place });
  await setRules(ev, [same('desk'), same('both'), same('both')]);
  assert.deepEqual(await now(), [[130, 150, 90], [110, 150, 90]]);
});

test('prices: free, and what is refused', async () => {
  const ev = await makeEvent({ slug: 'price-free', types: [{ ...eventInput().types[0], prices: [0] }], price_rules: [rule()] });
  const o = await sell(ev, { items: [{ type: ev.types[0].id, qty: 2 }], expect: 0 });
  assert.deepEqual([o.view.total, o.view.tickets.map((t) => t.paid)], [0, [true, true]]);
  const save = (over) => call('admin', 'save_event', [asInput(ev, over)]);
  await rejects(save({ types: [{ ...ev.types[0], prices: [-1] }] }), /bad_price/);
  for (const bad of [{ when: 'later' }, { place: 'moon' }, { when: 'at' }]) await rejects(save({ price_rules: [rule(bad)] }), /bad_rule/);
  await rejects(save({ price_rules: 'x' }), /bad_rule/);
  // prices without a rule are dropped, a rule without a price changes nothing
  await save({ types: [{ ...ev.types[0], prices: [null, 5, 6] }] });
  assert.deepEqual((await call('admin', 'admin_event', [ev.id])).types[0].prices, [null]);
  assert.equal((await desk(ev)).types[0].price, 100);
});

test('prices: the day of the event begins at midnight in Israel, or six hours before a late start', async () => {
  const from = async (start) => (await one(`select private.rule_from(jsonb_populate_record(null::public.events, jsonb_build_object('starts_at', $1::text)), '{"when":"day"}') f`, [start])).f.toISOString();
  assert.equal(await from('2027-02-02T18:30:00+02:00'), '2027-02-01T22:00:00.000Z');
  assert.equal(await from('2027-07-02T21:00:00+03:00'), '2027-07-01T21:00:00.000Z');
  assert.equal(await from('2027-02-02T00:30:00+02:00'), '2027-02-01T16:30:00.000Z');
  const ev = await priceEvent('price-day', [rule({ when: 'day' })], [120], [130], [null]);
  const d = await desk(ev);
  assert.equal(new Date(d.next_at).toISOString(), await from(ev.starts_at));
  assert.deepEqual(d.types.map((t) => [t.price, t.door]), [[100, false], [150, false], [80, false]]);
  assert.deepEqual(cost(await sell(ev, { expect: 100 })), [[100, 100, false]]); // thirty days ahead
  await db.query(`update public.events set starts_at = now() + interval '5 minutes' where id = $1`, [ev.id]);
  assert.deepEqual((await desk(ev)).types.map((t) => [t.price, t.door]), [[120, true], [130, true], [80, false]]);
  assert.equal((await desk(ev)).next_at, null);
  assert.deepEqual(cost(await sell(ev, { expect: 120 })), [[120, 120, true]]);
  assert.deepEqual(cost(await buy(ev, { expect: 100 })), [[100, 100, false]]); // still on the site
  await db.query(`update public.events set starts_at = now() - interval '5 minutes' where id = $1`, [ev.id]);
  assert.deepEqual(cost(await sell(ev, { expect: 120 })), [[120, 120, true]]); // after the start only the desk sells
  assert.equal((await call('anon', 'create_order', [order(ev)])).error, 'closed');
});

test('prices: a sale leaves the price of the desk alone, not the one for everybody; a promo code works on both', async () => {
  await noSales();
  const ev = await priceEvent('price-sale', [rule()], [120], [null], [null]);
  const [a, , c] = ev.types.map((t) => t.id);
  const id = await addSale({ percent: 50, event_id: ev.id, min_qty: 2 });
  assert.deepEqual(cost(await sell(ev, { items: [{ type: a, qty: 1 }, { type: c, qty: 1 }] })), [[120, 120, true], [80, 40, false]]);
  assert.equal(await usedOf(id), 1);
  await promo('DOOR-10', { percent: 10 });
  const o = await sell(ev, { items: [{ type: a, qty: 2 }], promo: 'DOOR-10', expect: 216 });
  assert.deepEqual([cost(o), o.view.promo_code], [[[120, 108, true], [120, 108, true]], 'DOOR-10']);
  await setRules(ev, [rule({ place: 'both' })]);
  assert.deepEqual(cost(await sell(ev, { items: [{ type: a, qty: 2 }], expect: 120 })), [[120, 60, false], [120, 60, false]]);
  assert.deepEqual(cost(await buy(ev, { items: [{ type: a, qty: 2 }], expect: 120 })), [[120, 60, false], [120, 60, false]]);
  await noSales();
});

test('prices: what visitors are told', async () => {
  const later = async (ev) => (await full(ev)).types.map((t) => t.later.map((l) => [l.at && new Date(l.at).toISOString(), l.price, l.desk]));
  const [t1, t2] = [hours(24), hours(48)];
  const ev = await priceEvent('price-told', [rule(), rule({ when: 'at', at: t1, place: 'both' }), rule({ when: 'at', at: t2 })], [130, 110, 140], [null, 170, 170], [80, null, null]);
  // the desk now, the site from t1, the desk from t2; the same price as on the site is not said twice
  assert.deepEqual(await later(ev), [[[t1, 110, false], [null, 130, true], [t2, 140, true]], [[t1, 170, false]], []]);
  await setRules(ev, [rule({ show: false }), rule({ when: 'at', at: t1, place: 'both', show: false }), rule({ when: 'at', at: t2 })]);
  assert.deepEqual(await later(ev), [[[t2, 140, true]], [], []]);
  // nothing hidden gets out, and the desk hears of it all
  assert.doesNotMatch(JSON.stringify(await full(ev)), /130|price_rules|"prices"/);
  assert.deepEqual((await desk(ev)).types.map((t) => [t.price, t.door]), [[130, true], [150, false], [80, true]]);
  assert.equal(new Date((await desk(ev)).next_at).toISOString(), t1);
  assert.equal('next_at' in (await full(ev)), false);
  assert.equal(await call('cashier', 'staff_event', ['no-such-event']), null);
  await rejects(call('anon', 'staff_event', [ev.slug]), /permission denied/);
});

test('prices: an older admin page keeps them; a save and a start rebuild the site', async () => {
  const ev = await priceEvent('price-old', [rule()], [120], [130], [null]);
  const seats = seatsOf(6);
  const { price_rules, ...old } = asInput(ev, { seats });
  await call('admin', 'save_event', [{ ...old, types: old.types.map(({ prices, ...t }) => t) }]);
  const kept = await call('admin', 'admin_event', [ev.id]);
  assert.deepEqual([kept.price_rules, kept.types.map((t) => t.prices)], [ev.price_rules, [[120], [130], [null]]]);
  const changed = async () => (await one(`select changed_at > now() - interval '30 seconds' c from private.site_rebuild`)).c;
  const reset = (at = 'null') => db.query(`update private.site_rebuild set changed_at = ${at}`);
  await reset();
  await call('admin', 'save_event', [asInput(kept, { seats, price_rules: [], types: kept.types.map((t) => ({ ...t, prices: [] })) })]);
  assert.equal(await changed(), true);
  const tick = async (r) => {
    await setRules(ev, [r]);
    await reset(`now() - interval '1 hour'`);
    await db.query('select private.sale_tick()');
    return changed();
  };
  assert.equal(await tick(rule({ when: 'at', at: hours(-0.5), place: 'both' })), true);
  assert.equal(await tick(rule({ when: 'at', at: hours(-2), place: 'both' })), false);
  assert.equal(await tick(rule({ when: 'at', at: hours(0.5), place: 'both' })), false);
  assert.equal(await tick(rule({ place: 'both' })), false);
  assert.equal(await tick(rule({ when: 'at', at: hours(-0.5) })), false); // the desk is not on the site
});

test('prices: the pages and the database count the same', async () => {
  await noSales();
  const base = [100, 99.99, 33.33, 0];
  const ev = await makeEvent({ slug: 'price-cross', types: base.map((price, i) => ({ ...eventInput().types[0], name: { ru: `T${i}` }, price, sort: i })) });
  for (const [c, x] of [['Y-P15', { percent: 15 }], ['Y-A50', { amount: 50 }]]) await promo(c, x);
  let seed = 11, sale = 0, own = 0;
  const rnd = (n) => Math.floor((seed = (seed * 48271) % 2147483647) / 2147483647 * n);
  for (let n = 0; n < 60; n++) {
    if (n % 5 === 0) {
      await noSales();
      for (let i = 0; i < 1 + rnd(3); i++) await addSale({ percent: 10 + rnd(60), event_id: ev.id, min_qty: 1 + rnd(3), type_ids: rnd(2) ? [] : ev.types.filter(() => rnd(2)).map((t) => t.id), max_tickets: rnd(2) ? null : 1 + rnd(4) });
    }
    const times = [hours(-3), hours(-2), hours(-1), hours(1)];
    const rules = Array.from({ length: rnd(5) }, () => { const w = rnd(5); return rule({ ...(w ? { when: 'at', at: times[w - 1] } : {}), place: ['desk', 'site', 'both'][rnd(3)] }); });
    const prices = base.map(() => rules.map(() => (rnd(3) ? rnd(20000) / 100 : null)));
    await setRules(ev, rules);
    for (const [i, t] of ev.types.entries()) await db.query('update public.ticket_types set prices = $2 where id = $1', [t.id, JSON.stringify(prices[i])]);
    const atDesk = rnd(3) > 0;
    const f = atDesk ? deskEvent(await desk(ev)) : siteEvent(await full(ev), Date.now());
    // the table in the event editor
    const want = (i, d) => priceOf(base[i], rules.map((r, k) => ({ at: r.at ? Date.parse(r.at) : -Infinity, place: r.place, price: prices[i][k] })), d, Date.now());
    assert.deepEqual(f.types.map((t) => t.price), base.map((_, i) => want(i, atDesk)), `prices ${n}`);
    own += f.types.some((t) => t.door);
    const qty = f.types.map(() => rnd(3));
    if (!qty.some(Boolean)) qty[2] = 1;
    const code = [null, null, 'Y-P15', 'Y-A50'][rnd(4)];
    const sum = priceOrder(f.types.flatMap((t, i) => Array(qty[i]).fill({ type: t.id, price: t.price })), f.sales,
      code && { code, percent: code === 'Y-P15' ? 15 : null, amount: code === 'Y-A50' ? 50 : null }, Date.now());
    const o = await (atDesk ? sell : buy)(ev, { items: f.types.map((t, i) => ({ type: t.id, qty: qty[i] })).filter((x) => x.qty), ...(code ? { promo: code } : {}), expect: sum.total });
    sale += sum.by === 'sale';
    assert.deepEqual(sums(o), [sum.subtotal, sum.discount, sum.total], `cart ${n}`);
  }
  assert.ok(sale > 5 && own > 5, `${sale} ${own}`);
  await noSales();
});
