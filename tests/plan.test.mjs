import test from 'node:test';
import assert from 'node:assert/strict';
import {
  checkPlan, emptyPlan, itemBounds, newId, planBounds, planSeats, standingCapacity, templatePlan, zoneSeatCount, SEAT_R,
} from '../src/lib/plan.ts';

const zone = { key: 'zone0001', kind: 'seats', name: { ru: 'Партер' }, color: '#ffffff' };
const stand = { key: 'zone0002', kind: 'standing', name: { ru: 'Вход' }, color: '#ffffff' };
const rows = (more = {}) => ({
  id: 'rows0001', type: 'rows', zone: zone.key, x: 500, y: 400, rot: 0,
  rows: [{ label: '1', seats: 5 }, { label: '2', seats: 5 }, { label: '3', seats: 5 }],
  seatStart: 1, reverse: false, gapX: 34, gapY: 38, curve: 0, aisles: [], off: [], ...more,
});
const table = (more = {}) => ({
  id: 'tabl0001', type: 'table', zone: zone.key, x: 200, y: 200, rot: 0, shape: 'round', label: '7', seats: 8, w: 80, h: 80, off: [], ...more,
});
const plan = (...items) => ({ ...emptyPlan(), zones: [zone], items });
const near = (a, b, eps = 0.05) => assert.ok(Math.abs(a - b) <= eps, `${a} != ${b}`);
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const codes = (p) => checkPlan(p).map((x) => x.code);

test('newId and emptyPlan', () => {
  assert.match(newId(), /^[a-z0-9]{8}$/);
  assert.notEqual(newId(), newId());
  assert.deepEqual(emptyPlan(), { v: 1, w: 1200, h: 800, zones: [], items: [] });
});

test('straight rows: counts, keys, labels, exact places', () => {
  const s = planSeats(plan(rows()));
  assert.equal(s.length, 15);
  assert.equal(s[0].key, 'rows0001:0:0');
  assert.equal(s.at(-1).key, 'rows0001:2:4');
  assert.deepEqual([s[0].x, s[0].y, s[0].row, s[0].seat, s[0].place], [432, 362, '1', '1', 'row']);
  assert.deepEqual([s[7].x, s[7].y], [500, 400]);
});

test('keys and numbers survive moving and rotating', () => {
  const id = (p) => planSeats(p).map((s) => `${s.key}|${s.row}|${s.seat}`);
  assert.deepEqual(id(plan(rows({ x: 10, y: 20, rot: 135, curve: -40 }))), id(plan(rows())));
});

test('rotation is clockwise around the item centre', () => {
  const a = planSeats(plan(rows()));
  const b = planSeats(plan(rows({ rot: 90 })));
  a.forEach((s, i) => {
    near(b[i].x, 500 - (s.y - 400));
    near(b[i].y, 400 + (s.x - 500));
  });
});

test('seatStart and reverse', () => {
  const s = planSeats(plan(rows({ seatStart: 10, reverse: true })));
  assert.deepEqual(s.slice(0, 5).map((x) => x.seat), ['14', '13', '12', '11', '10']);
  assert.equal(s[0].key, 'rows0001:0:0');
});

test('rows of different lengths are centred', () => {
  const s = planSeats(plan(rows({ rows: [{ label: 'A', seats: 2 }, { label: 'B', seats: 7 }] })));
  near((s[0].x + s[1].x) / 2, 500);
  near((s[2].x + s[8].x) / 2, 500);
});

test('the same aisle twice is twice as wide', () => {
  const s = planSeats(plan(rows({ rows: [{ label: '1', seats: 4 }], aisles: [2, 2] })));
  assert.deepEqual(s.slice(1).map((p, i) => Math.round(p.x - s[i].x)), [34, 102, 34]);
});

test('a drawn shape adds no seats and no problems, but it is inside the bounds', () => {
  const p = plan(rows());
  const wall = { id: 'shape001', type: 'shape', look: 'floor', x: 500, y: 400, rot: 0, w: 1000, h: 600, label: {}, paths: [[[-500, -500], [500, -500], [500, 500], [-500, 500]]] };
  const q = { ...p, items: [wall, ...p.items] };
  assert.equal(planSeats(q).length, planSeats(p).length);
  assert.deepEqual(checkPlan(q), checkPlan(p));
  assert.deepEqual(planBounds(q), { x: -30, y: 70, w: 1060, h: 660 });
});

test('aisles leave exactly one empty seat', () => {
  const s = planSeats(plan(rows({ rows: [{ label: '1', seats: 6 }], aisles: [2, 4, 6, 40] })));
  const gaps = s.slice(1).map((x, i) => x.x - s[i].x);
  assert.deepEqual(gaps, [34, 68, 34, 68, 34]);
  near((s[0].x + s[5].x) / 2, 500);
});

test('curve: rows are concentric arcs with even spacing', () => {
  for (const curve of [60, -60, 100, -100]) {
    const s = planSeats(plan(rows({ curve, rows: [1, 2, 3].map((n) => ({ label: String(n), seats: 15 })) })));
    const side = Math.sign(curve);
    // circle centre from three seats of the middle row
    const [a, b, c] = [s[15], s[22], s[29]];
    assert.equal(Math.sign(a.y - b.y), -side, 'ends bend towards the centre');
    near(a.y, c.y);
    const cy = b.y - (side * ((a.x - b.x) ** 2 + (a.y - b.y) ** 2)) / (2 * Math.abs(a.y - b.y));
    for (let r = 0; r < 3; r++) {
      const row = s.slice(r * 15, r * 15 + 15);
      const radius = dist(row[0], { x: 500, y: cy });
      for (const p of row) near(dist(p, { x: 500, y: cy }), radius, 0.5);
      const steps = row.slice(1).map((p, i) => dist(p, row[i]));
      for (const d of steps) {
        near(d, steps[0], 0.05);
        assert.ok(d > 33 && d <= 34.01);
      }
      near(row[7].x, 500);
      near(row[7].y, 400 + (r - 1) * 38);
    }
    assert.ok(!codes(plan(rows({ curve }))).includes('overlap'));
  }
});

test('round table: seats evenly around it', () => {
  const s = planSeats(plan(table()));
  assert.equal(s.length, 8);
  assert.equal(s[0].key, 'tabl0001:0');
  assert.deepEqual([s[0].row, s[0].seat, s[0].place, s[0].x, s[0].y], ['7', '1', 'table', 200, 143]);
  s.forEach((p, i) => {
    near(dist(p, { x: 200, y: 200 }), 57);
    near(dist(p, s[(i + 1) % 8]), 2 * 57 * Math.sin(Math.PI / 8));
  });
});

test('rect table: long sides first, ends when needed', () => {
  const at = (more) => planSeats(plan(table({ shape: 'rect', w: 120, h: 60, ...more })));
  const eight = at({});
  assert.equal(eight.filter((p) => p.y < 200).length, 4);
  assert.equal(eight.filter((p) => p.y > 200).length, 4);
  const ten = at({ seats: 10 });
  assert.equal(ten.filter((p) => p.y === 200).length, 2);
  const tall = at({ w: 60, h: 120 });
  assert.equal(tall.filter((p) => p.x < 200).length, 4);
  for (const seats of [1, 3, 9, 11, 12, 30]) assert.equal(at({ seats }).length, seats);
  for (const seats of [1, 5, 8, 10, 12]) assert.ok(!codes(plan(table({ shape: 'rect', w: 120, h: 60, seats }))).includes('overlap'), `${seats}`);
});

test('off seats and zone counts', () => {
  const p = plan(rows({ off: ['rows0001:0:0', 'rows0001:2:4'] }), table({ off: ['tabl0001:3'] }));
  assert.equal(planSeats(p).filter((s) => s.off).length, 3);
  assert.equal(zoneSeatCount(p, zone.key), 20);
  const st = { ...emptyPlan(), zones: [stand], items: [
    { id: 'st000001', type: 'standing', zone: stand.key, x: 0, y: 0, rot: 0, w: 100, h: 100, capacity: 40 },
    { id: 'st000002', type: 'standing', zone: stand.key, x: 0, y: 200, rot: 0, w: 100, h: 100, capacity: 2 },
  ] };
  assert.equal(standingCapacity(st, stand.key), 42);
  assert.deepEqual(checkPlan(st), []);
});

test('bounds hold every seat, rotated or not', () => {
  const p = plan(rows({ rot: 33, curve: 50 }), table({ rot: 70, shape: 'rect', w: 160 }));
  const b = planBounds(p);
  for (const s of planSeats(p)) {
    assert.ok(s.x - SEAT_R > b.x && s.x + SEAT_R < b.x + b.w && s.y - SEAT_R > b.y && s.y + SEAT_R < b.y + b.h);
  }
  const box = itemBounds({ id: 'd', type: 'stage', x: 0, y: 0, rot: 90, w: 100, h: 20, label: {} });
  assert.deepEqual([box.x, box.y, box.w, box.h], [-10, -50, 20, 100]);
  assert.deepEqual(planBounds(emptyPlan()), { x: 0, y: 0, w: 1200, h: 800 });
});

test('checkPlan finds each problem', () => {
  assert.deepEqual(codes(emptyPlan()), ['empty']);
  assert.ok(codes({ ...plan(rows()), zones: [zone, stand] }).includes('zone_empty'));
  assert.ok(codes(plan(rows({ zone: 'nope' }))).includes('zone_missing'));
  assert.ok(codes({ ...plan(rows({ zone: stand.key })), zones: [stand] }).includes('zone_kind'));
  const two = plan(rows(), rows({ id: 'rows0002', y: 700 }));
  assert.deepEqual(checkPlan(two), [{ code: 'row_dup', item: 'rows0002', zone: zone.key, row: '1', seat: '1' }]);
  // One row in two parts, 1-3 and 4-6, is fine; one shared seat number is not; a seat taken out does not count.
  const half = (more) => plan(rows({ rows: [{ label: '8', seats: 3 }] }), rows({ id: 'rows0002', y: 700, rows: [{ label: '8', seats: 3 }], ...more }));
  assert.deepEqual(checkPlan(half({ seatStart: 4 })), []);
  assert.deepEqual(checkPlan(half({ seatStart: 3 })), [{ code: 'row_dup', item: 'rows0002', zone: zone.key, row: '8', seat: '3' }]);
  assert.deepEqual(checkPlan(half({ seatStart: 3, off: ['rows0002:0:0'] })), []);
  const other = { ...zone, key: 'zone0003' };
  assert.deepEqual(checkPlan({ ...plan(rows(), rows({ id: 'rows0002', y: 700, zone: other.key })), zones: [zone, other] }), []);
  assert.deepEqual(codes(plan(table(), table({ id: 'tabl0002', x: 600 }))), ['table_dup']);
  assert.ok(codes(plan(rows(), table({ x: 500, y: 400 }))).includes('overlap'));
});

test('templates are free of problems', () => {
  for (const k of ['theatre', 'banquet', 'standing', 'mixed']) {
    const p = templatePlan(k);
    assert.deepEqual(checkPlan(p), [], k);
    assert.equal(new Set(planSeats(p).map((s) => s.key)).size, planSeats(p).length);
  }
});
