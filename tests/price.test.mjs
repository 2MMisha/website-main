import test from 'node:test';
import assert from 'node:assert/strict';
import { atDoor, discountOf, priceOrder, salePrice } from '../src/lib/price.ts';

const NOW = Date.parse('2027-01-01T10:00:00Z');
const sale = (more = {}) => ({ id: 's1', name: {}, percent: 20, amount: null, price: null, types: [], min_qty: 1, per_order: null, left: null, ends_at: null, ...more });
const t = (price, type = 'a') => ({ type, price });

test('percent, shekels off and a new price', () => {
  assert.equal(priceOrder([t(100), t(100)], [sale()], null, NOW).total, 160);
  assert.equal(priceOrder([t(100)], [sale({ percent: null, amount: 30 })], null, NOW).total, 70);
  assert.equal(priceOrder([t(20)], [sale({ percent: null, amount: 30 })], null, NOW).total, 0);
  assert.equal(priceOrder([t(100)], [sale({ percent: null, price: 70 })], null, NOW).total, 70);
  assert.equal(priceOrder([t(50)], [sale({ percent: null, price: 70 })], null, NOW).by, null); // never dearer
  assert.equal(priceOrder([t(33.33)], [sale({ percent: 12.5 })], null, NOW).total, 29.16);
});

test('only so many tickets at the sale price', () => {
  const p = priceOrder([t(100), t(100), t(100)], [sale({ left: 2 })], null, NOW);
  assert.deepEqual([p.subtotal, p.discount, p.total, p.by], [300, 40, 260, 'sale']);
  assert.deepEqual(p.lines.map((l) => l.amount), [80, 80, 100]);
  assert.equal(priceOrder([t(100), t(100), t(100)], [sale({ per_order: 1 })], null, NOW).total, 280);
  assert.equal(priceOrder([t(100)], [sale({ left: 0 })], null, NOW).total, 100);
  assert.deepEqual(priceOrder([t(50), t(100)], [sale({ left: 1 })], null, NOW).lines.map((l) => l.amount), [50, 80]); // the bigger saving first
});

test('time, ticket type and the size of the order', () => {
  assert.equal(priceOrder([t(100)], [sale({ ends_at: '2027-01-01T10:00:00Z' })], null, NOW).total, 100);
  assert.equal(priceOrder([t(100)], [sale({ ends_at: '2027-01-01T10:00:01Z' })], null, NOW).total, 80);
  assert.equal(priceOrder([t(100, 'a'), t(100, 'b')], [sale({ types: ['b'] })], null, NOW).total, 180);
  assert.equal(priceOrder([t(100), t(100)], [sale({ min_qty: 3 })], null, NOW).total, 200);
  assert.equal(priceOrder([t(100), t(100), t(100)], [sale({ min_qty: 3 })], null, NOW).total, 240);
});

test('two sales: one ticket gets one of them, the better first', () => {
  const p = priceOrder([t(100), t(100)], [sale(), sale({ id: 's2', percent: 50, left: 1 })], null, NOW);
  assert.deepEqual(p.lines.map((l) => l.sale), ['s2', 's1']);
  assert.equal(p.total, 130);
});

test('a sale and a promo code do not add up', () => {
  const code = { code: 'X', percent: 30, amount: null };
  assert.deepEqual([priceOrder([t(100)], [sale()], code, NOW).total, priceOrder([t(100)], [sale()], code, NOW).by], [70, 'promo']);
  assert.equal(priceOrder([t(100)], [sale({ percent: 30 })], code, NOW).by, 'sale'); // a draw keeps the code
  assert.equal(priceOrder([t(100)], undefined, code, NOW).total, 70);
  assert.equal(discountOf(10, { percent: null, amount: 50 }), 10);
});

test('the price tag of a type', () => {
  const type = { id: 'a', price: 100 };
  assert.equal(salePrice(type, [sale(), sale({ id: 's2', percent: 25 })], NOW).price, 75);
  assert.equal(salePrice(type, [sale({ min_qty: 2 })], NOW), null);
  assert.equal(salePrice(type, undefined, NOW), null);
});

test('the desk: door prices from their hour on, and no sales on them', () => {
  const ev = (more = {}) => ({ types: [{ id: 'a', price: 100, door_price: 120 }, { id: 'b', price: 80, door_price: null }], sales: [sale(), sale({ id: 's2', types: ['a'] })], door_from: '2027-01-01T10:00:00Z', ...more });
  const on = atDoor(ev(), NOW);
  assert.deepEqual([on.types.map((x) => x.price), on.sales.map((s) => [s.id, s.types])], [[120, 80], [['s1', ['b']]]]);
  assert.deepEqual(atDoor(ev({ door_from: null }), NOW).types.map((x) => x.price), [120, 80]);
  assert.deepEqual(atDoor(ev({ types: [{ id: 'a', price: 100, door_price: 0 }] }), NOW).types.map((x) => x.price), [0]);
  for (const same of [ev({ door_from: '2027-01-01T10:00:01Z' }), ev({ door_from: undefined }), ev({ types: [{ id: 'a', price: 100 }] })]) assert.equal(atDoor(same, NOW), same);
});
