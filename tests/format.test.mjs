import test from 'node:test';
import assert from 'node:assert/strict';
import * as f from '../src/lib/format.ts';

const nb = (s) => s.replace(/\u00a0/g, ' ').replace(/[\u2066\u2069]/g, '');

test('tr falls back to a filled language', () => {
  assert.equal(f.tr({ ru: 'р', en: 'e' }, 'ru'), 'р');
  assert.equal(f.tr({ ru: 'р', en: 'e' }, 'he'), 'e');
  assert.equal(f.tr({ he: 'ה', en: 'e', ru: '' }, 'ru'), 'ה');
  assert.equal(f.tr({}, 'en'), '');
});
test('money and price range', () => {
  assert.equal(nb(f.money(120)), '120 ₪');
  assert.equal(nb(f.money(76.5)), '76.50 ₪');
  assert.equal(nb(f.money(1200)), '1,200 ₪');
  assert.equal(f.priceRange({ price_from: 0, price_to: 0 }, 'ru'), 'Бесплатно');
  assert.equal(nb(f.priceRange({ price_from: 80, price_to: 120 }, 'en')), 'from 80 ₪');
  assert.equal(nb(f.priceRange({ price_from: 80, price_to: 80 }, 'he')), '80 ₪');
});
test('dates are in Israel time, 24h', () => {
  const iso = '2027-01-16T17:00:00Z';
  assert.equal(nb(f.timeRange(iso, '2027-01-16T20:30:00Z')), '19:00–22:30');
  assert.match(f.dateLong(iso, 'ru'), /суббота, 16 января 2027$/);
  assert.match(f.dateTime(iso, 'en'), /16 January 2027, 19:00/);
  assert.match(f.dateShort(iso, 'he'), /16/);
  // summer time and a date that changes across midnight
  assert.match(f.dateTime('2027-07-01T22:30:00Z', 'en'), /2 July 2027, 01:30/);
});
test('phones', () => {
  for (const p of ['054-779-8676', '+972 54 779 8676', '972547798676', '+972-054-7798676', '00972547798676'])
    assert.equal(f.normPhone(p), '972547798676', p);
  assert.ok(f.validPhone('054-779-8676'));
  assert.ok(f.validPhone('+7 916 123-45-67'));
  assert.ok(!f.validPhone('054-779'));
  assert.ok(!f.validPhone('abc0547798676'));
  assert.equal(f.waLink('054-779-8676', 'a b'), 'https://wa.me/972547798676?text=a%20b');
  assert.equal(f.waLink('', 'x'), 'https://wa.me/?text=x');
});
test('teudat zeut check digit', () => {
  assert.ok(f.validTz('000000018'));
  assert.ok(f.validTz('123456782'));
  assert.ok(f.validTz('18') === false);
  assert.ok(!f.validTz('123456789'));
  assert.ok(!f.validTz('000000000'));
  assert.ok(!f.validTz('12345678a'));
});
test('seat text', () => {
  assert.equal(f.seatText({ place: 'row', row: '3', seat: '5' }, 'ru'), 'Ряд 3, место 5');
  assert.equal(f.seatText({ place: 'table', row: '2', seat: '4' }, 'en'), 'Table 2, seat 4');
  assert.equal(f.seatText({ place: null, row: null, seat: null }, 'he'), '');
});
