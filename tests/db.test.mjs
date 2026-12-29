// The money and access rules, run against the real migrations in an in-process
// Postgres (PGlite): no Docker, no Supabase project.
//   node --test tests/db.test.mjs
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { readdirSync, readFileSync } from 'node:fs';
import { test, before } from 'node:test';
import assert from 'node:assert/strict';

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
  'admin_event', 'save_event', 'delete_event', 'event_report', 'cancel_tickets', 'reset_entry', 'resend_tickets', 'make_promos', 'retry_mails', 'summary_now'];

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
  const src = ['index', 'mail', 'staff'].map((f) => readFileSync(new URL(`../supabase/functions/app/${f}.ts`, import.meta.url), 'utf8')).join('');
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
    ['make_promos', [{ count: 1, prefix: 'X', percent: 5, amount: null }]]];
  for (const who of ['cashier', 'controller', 'outsider']) {
    for (const [fn, args] of adminOnly) await rejects(call(who, fn, args), /forbidden/);
  }
  await rejects(call('controller', 'staff_find_orders', [id, '']), /forbidden/);
  await rejects(call('controller', 'staff_create_order', [{}]), /forbidden/);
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
    'slug', 'source', 'starts_at', 'state', 'summary', 'title'].sort());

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
  await db.query(`update public.settings set notify_email = 'owner@test.il' where id = 1`);
  const ev = await makeEvent();
  await db.query('insert into net.broken values (true)');
  const o = await buy(ev); // a dead network never fails an order
  await db.query('delete from net.broken');
  const jobs = await call('service', 'jobs_take', [10]);
  assert.deepEqual(jobs.map((j) => [j.kind, j.recipient, j.order_token, j.tries]),
    [['tickets', 'buyer@example.com', o.token, 1]]); // the owner gets one letter a day, not one per order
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

test('one letter a day with the results, only when something was sold', async () => {
  await db.query(`update public.mail_outbox set status = 'sent'`);
  await db.query(`update public.settings set notify_email = 'owner@test.il' where id = 1`);
  await db.query('update private.day_summary set till = now()'); // what the other tests sold is over
  const letters = () => rows(`select data from public.mail_outbox where kind = 'summary' order by id`);
  const night = async (day) => db.query(`select private.daily_summary((((now() at time zone 'Asia/Jerusalem')::date + $1::int) + time '23:01') at time zone 'Asia/Jerusalem')`, [day]);
  await db.query(`select private.daily_summary((((now() at time zone 'Asia/Jerusalem')::date + 1) + time '22:01') at time zone 'Asia/Jerusalem')`);
  await night(1);
  assert.equal((await letters()).length, 0); // 22:00 is too early, and a day without sales is quiet

  await db.query('update private.day_summary set till = now()');
  const ev = await makeEvent({ slug: 'summary' });
  const a = await buy(ev, { pay_by: 'bit', items: [{ type: ev.types[0].id, qty: 2 }], expect: 200 });
  const b = await buy(ev, { pay_by: 'cash' });
  const c = await buy(ev, { pay_by: 'transfer' });
  await call('cashier', 'take_payment', [b.view.id, null, 'cash', null]);
  await call('anon', 'cancel_my_order', [c.token]);
  await db.query(`update public.mail_outbox set status = 'sent'`);
  await night(2);
  await night(2);
  assert.equal((await letters()).length, 1);
  const [job, none] = await call('service', 'jobs_take', [10]);
  assert.equal(none, undefined);
  assert.deepEqual([job.kind, job.recipient, job.order_token], ['summary', 'owner@test.il', null]);
  const s = job.summary;
  assert.deepEqual(s.events.map((e) => [e.title.ru, e.tickets, e.amount, e.total]), [['Концерт', 3, 300, 3]]);
  assert.deepEqual([s.money, s.cancelled], [[{ method: 'cash', amount: 100 }], 1]);
  assert.deepEqual(s.waiting.filter((w) => w.phone === a.input.phone || w.phone.endsWith(a.input.phone.slice(1))).map((w) => [w.name, w.due, w.pay_by]), [['Иван Петров', 200, 'bit']]);
  await call('service', 'jobs_done', [job.id, true, null]);
  await night(3); // nothing new since
  assert.equal((await letters()).length, 1);

  await rejects(call('cashier', 'summary_now'), /forbidden/);
  await rejects(call('anon', 'summary_now'), /denied/);
  await db.query('update private.day_summary set till = null');
  assert.deepEqual(await call('admin', 'summary_now'), { ok: true });
  assert.equal((await call('service', 'jobs_take', [10]))[0].kind, 'summary');
  await db.query(`update public.settings set notify_email = '' where id = 1`);
  assert.equal((await call('admin', 'summary_now')).error, 'no_email');
  await db.exec(readFileSync(new URL('../supabase/migrations/20261229030000_daily_summary.sql', import.meta.url), 'utf8')); // can run again
});
