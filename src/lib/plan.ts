// Hall plan geometry: pure functions, no DOM. See "Hall plan" in types.ts.
import type { L10n, Plan, PlanItem, PlanSeat, RowsItem, TableItem, Zone } from './types';

export const SEAT_R = 13; // seat radius, plan units
export const GAP_X = 34;
export const GAP_Y = 38;
const TABLE_OFFSET = 17; // from the table edge to the seat centre
const TABLE_PITCH = 30; // smallest distance between seats along a rect table
const OVERLAP = 20; // seat centres closer than this collide
const ROW_LABEL = 30; // from the outer seat to the row label
const PAD = 30;
const MAX_HALF_ANGLE = (75 * Math.PI) / 180; // front row at curve 100

export interface Pt { x: number; y: number }
export interface Box { x: number; y: number; w: number; h: number }
export interface Problem { code: ProblemCode; item?: string; zone?: string; row?: string; seat?: string } // row and seat: only for row_dup
export type ProblemCode = 'empty' | 'zone_empty' | 'zone_missing' | 'zone_kind' | 'row_dup' | 'table_dup' | 'overlap' | 'capacity';

export function emptyPlan(): Plan {
  return { v: 1, w: 1200, h: 800, zones: [], items: [] };
}

export function newId(): string {
  const abc = 'abcdefghijklmnopqrstuvwxyz0123456789';
  return Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => abc[b % 36]).join('');
}

const round = (n: number) => Math.round(n * 100) / 100 || 0;

export function rotate(x: number, y: number, deg: number): Pt {
  if (!deg) return { x, y };
  const a = (deg * Math.PI) / 180;
  const c = Math.cos(a), s = Math.sin(a);
  return { x: x * c - y * s, y: x * s + y * c };
}

/** Item-local point (before rotation, relative to the centre) to plan coordinates. */
export function toWorld(it: { x: number; y: number; rot: number }, p: Pt): Pt {
  const r = rotate(p.x, p.y, it.rot);
  return { x: round(it.x + r.x), y: round(it.y + r.y) };
}

interface LocalRow { label: string; seats: Pt[]; ends: [Pt, Pt] | null }

function localRows(it: RowsItem): LocalRow[] {
  const gx = it.gapX > 0 ? it.gapX : GAP_X;
  const gy = it.gapY > 0 ? it.gapY : GAP_Y;
  const rows = it.rows.map((r) => {
    const n = Math.max(0, Math.floor(r.seats) || 0);
    const u: number[] = [];
    let gaps = 0;
    for (let i = 0; i < n; i++) {
      if (i > 0) gaps += it.aisles.filter((a) => a === i).length;
      u.push((i + gaps) * gx);
    }
    const half = n ? u[n - 1] / 2 : 0;
    return { label: r.label, u: u.map((v) => v - half), half };
  });
  const depth = ((rows.length - 1) / 2) * gy;
  const widest = Math.max(0, ...rows.map((r) => r.half));
  const curve = Math.max(-100, Math.min(100, it.curve || 0));
  // All rows share one centre, `radius` away from the middle of the block:
  // in front of the first row (curve > 0) or behind the last one (curve < 0).
  const radius = curve ? (depth + Math.max(widest / MAX_HALF_ANGLE, 2 * gy)) / (Math.abs(curve) / 100) : 0;
  const side = Math.sign(curve);
  return rows.map((r, ri) => {
    const v = (ri - (rows.length - 1) / 2) * gy;
    const at = (u: number): Pt => {
      if (!side) return { x: u, y: v };
      const rr = radius + side * v; // this row's own radius: arc length = u
      return { x: rr * Math.sin(u / rr), y: side * (rr * Math.cos(u / rr) - radius) };
    };
    return {
      label: r.label,
      seats: r.u.map(at),
      ends: r.u.length ? [at(-r.half - ROW_LABEL), at(r.half + ROW_LABEL)] : null,
    };
  });
}

function localTable(it: TableItem): Pt[] {
  const n = Math.max(0, Math.floor(it.seats) || 0);
  if (it.shape === 'round') {
    const r = it.w / 2 + TABLE_OFFSET;
    return Array.from({ length: n }, (_, i) => {
      const a = -Math.PI / 2 + (2 * Math.PI * i) / n;
      return { x: r * Math.cos(a), y: r * Math.sin(a) };
    });
  }
  const tall = it.h > it.w;
  const long = tall ? it.h : it.w, short = tall ? it.w : it.h;
  let perSide = Math.max(1, Math.floor(long / TABLE_PITCH));
  const perEnd = Math.max(1, Math.floor(short / TABLE_PITCH));
  const extra = Math.max(0, n - 2 * perSide);
  let right = Math.min(perEnd, Math.ceil(extra / 2));
  let left = Math.min(perEnd, extra - right);
  if (extra > right + left) perSide = Math.ceil((n - right - left) / 2); // too small a table
  const sides = n - right - left;
  const top = Math.min(perSide, Math.ceil(sides / 2));
  const bottom = sides - top;
  const spread = (count: number, len: number, i: number) => -len / 2 + (len * (i + 0.5)) / count;
  const x = long / 2 + TABLE_OFFSET, y = short / 2 + TABLE_OFFSET;
  const pts: Pt[] = [];
  // Clockwise, starting on the upper long side.
  for (let i = 0; i < top; i++) pts.push({ x: spread(top, long, i), y: -y });
  for (let i = 0; i < right; i++) pts.push({ x, y: spread(right, short, i) });
  for (let i = 0; i < bottom; i++) pts.push({ x: -spread(bottom, long, i), y });
  for (let i = 0; i < left; i++) pts.push({ x: -x, y: -spread(left, short, i) });
  // A table standing upright is the same thing turned a quarter clockwise.
  return tall ? pts.map((p) => ({ x: -p.y, y: p.x })) : pts;
}

/** Seats of one item, in plan coordinates. */
export function itemSeats(it: PlanItem): PlanSeat[] {
  const out: PlanSeat[] = [];
  if (it.type === 'rows') {
    const off = new Set(it.off);
    localRows(it).forEach((row, ri) => {
      const n = row.seats.length;
      row.seats.forEach((p, i) => {
        const key = `${it.id}:${ri}:${i}`; // i counts from the left, so numbering changes keep keys in place
        const num = it.seatStart + (it.reverse ? n - 1 - i : i);
        out.push({ key, item: it.id, zone: it.zone, place: 'row', row: row.label, seat: String(num), ...toWorld(it, p), off: off.has(key) });
      });
    });
  } else if (it.type === 'table') {
    const off = new Set(it.off);
    localTable(it).forEach((p, i) => {
      const key = `${it.id}:${i}`;
      out.push({ key, item: it.id, zone: it.zone, place: 'table', row: it.label, seat: String(i + 1), ...toWorld(it, p), off: off.has(key) });
    });
  }
  return out;
}

export function planSeats(plan: Plan): PlanSeat[] {
  return plan.items.flatMap(itemSeats);
}

/** Where the row numbers go: just outside both ends of every row. */
export function rowLabelPoints(it: RowsItem): (Pt & { label: string })[] {
  return localRows(it).flatMap((r) => (r.ends && r.label ? r.ends.map((p) => ({ label: r.label, ...toWorld(it, p) })) : []));
}

/** Box of an item before rotation, relative to its centre (curved rows are not symmetric). */
export function localBox(it: PlanItem): Box {
  if (it.type === 'rows' || it.type === 'table') {
    const pts = it.type === 'rows' ? localRows(it).flatMap((r) => r.seats) : localTable(it);
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const p of pts) {
      x0 = Math.min(x0, p.x - SEAT_R); x1 = Math.max(x1, p.x + SEAT_R);
      y0 = Math.min(y0, p.y - SEAT_R); y1 = Math.max(y1, p.y + SEAT_R);
    }
    if (it.type === 'table') {
      x0 = Math.min(x0, -it.w / 2); x1 = Math.max(x1, it.w / 2);
      const h = it.shape === 'round' ? it.w : it.h;
      y0 = Math.min(y0, -h / 2); y1 = Math.max(y1, h / 2);
    }
    if (x0 > x1) return { x: -SEAT_R, y: -SEAT_R, w: 2 * SEAT_R, h: 2 * SEAT_R };
    return { x: round(x0), y: round(y0), w: round(x1 - x0), h: round(y1 - y0) };
  }
  return { x: -it.w / 2, y: -it.h / 2, w: it.w, h: it.h };
}

function hull(pts: Pt[]): Box {
  const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y);
  const x = Math.min(...xs), y = Math.min(...ys);
  return { x: round(x), y: round(y), w: round(Math.max(...xs) - x), h: round(Math.max(...ys) - y) };
}

export function corners(it: PlanItem, b: Box = localBox(it)): Pt[] {
  return [[b.x, b.y], [b.x + b.w, b.y], [b.x + b.w, b.y + b.h], [b.x, b.y + b.h]].map(([x, y]) => toWorld(it, { x, y }));
}

/** Axis-aligned box of an item on the plan. */
export function itemBounds(it: PlanItem): Box {
  if (it.type === 'rows') {
    const s = itemSeats(it);
    if (s.length) {
      const b = hull(s);
      return { x: round(b.x - SEAT_R), y: round(b.y - SEAT_R), w: round(b.w + 2 * SEAT_R), h: round(b.h + 2 * SEAT_R) };
    }
  }
  return hull(corners(it));
}

/** Tight box around everything, with padding. An empty plan gives the canvas. */
export function planBounds(plan: Plan): Box {
  const pts: Pt[] = [];
  for (const it of plan.items) {
    const b = itemBounds(it);
    pts.push({ x: b.x, y: b.y }, { x: b.x + b.w, y: b.y + b.h });
    if (it.type === 'rows') for (const p of rowLabelPoints(it)) pts.push({ x: p.x - 10, y: p.y - 10 }, { x: p.x + 10, y: p.y + 10 });
  }
  if (!pts.length) return { x: 0, y: 0, w: plan.w, h: plan.h };
  const b = hull(pts);
  return { x: round(b.x - PAD), y: round(b.y - PAD), w: round(b.w + 2 * PAD), h: round(b.h + 2 * PAD) };
}

export function standingCapacity(plan: Plan, zoneKey: string): number {
  return plan.items.reduce((n, it) => (it.type === 'standing' && it.zone === zoneKey ? n + (it.capacity || 0) : n), 0);
}

export function zoneSeatCount(plan: Plan, zoneKey: string): number {
  return planSeats(plan).filter((s) => s.zone === zoneKey && !s.off).length;
}

export function checkPlan(plan: Plan): Problem[] {
  const out: Problem[] = [];
  const zones = new Map(plan.zones.map((z) => [z.key, z]));
  const used = new Set<string>();
  const labels = new Set<string>();
  let places = 0;
  for (const it of plan.items) {
    if (it.type !== 'rows' && it.type !== 'table' && it.type !== 'standing') continue;
    used.add(it.zone);
    const z = zones.get(it.zone);
    if (!z) out.push({ code: 'zone_missing', item: it.id });
    else if ((z.kind === 'standing') !== (it.type === 'standing')) out.push({ code: 'zone_kind', item: it.id, zone: z.key });
    if (it.type === 'standing') {
      if (!(it.capacity > 0)) out.push({ code: 'capacity', item: it.id, zone: it.zone });
      places += Math.max(0, it.capacity || 0);
      continue;
    }
    if (it.type === 'table') {
      const k = JSON.stringify([it.zone, it.label.trim().toLowerCase()]);
      if (labels.has(k)) out.push({ code: 'table_dup', item: it.id, zone: it.zone });
      labels.add(k);
      continue;
    }
    // A row may stand in several parts (1-12, then 13-24): only the same row and seat twice is a mistake.
    let twin: PlanSeat | undefined;
    for (const s of itemSeats(it)) {
      if (s.off) continue;
      const k = JSON.stringify([it.zone, s.row.trim().toLowerCase(), s.seat]);
      if (labels.has(k)) twin ??= s;
      labels.add(k);
    }
    if (twin) out.push({ code: 'row_dup', item: it.id, zone: it.zone, row: twin.row, seat: twin.seat });
  }
  for (const z of plan.zones) if (!used.has(z.key)) out.push({ code: 'zone_empty', zone: z.key });

  const seats = planSeats(plan);
  places += seats.filter((s) => !s.off).length;
  const grid = new Map<string, PlanSeat[]>();
  const clashed = new Set<string>();
  for (const s of seats) {
    const cx = Math.floor(s.x / OVERLAP), cy = Math.floor(s.y / OVERLAP);
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++)
        for (const o of grid.get(`${cx + dx},${cy + dy}`) ?? [])
          if (Math.hypot(o.x - s.x, o.y - s.y) < OVERLAP) clashed.add(s.item);
    const k = `${cx},${cy}`;
    const cell = grid.get(k);
    if (cell) cell.push(s);
    else grid.set(k, [s]);
  }
  for (const item of clashed) out.push({ code: 'overlap', item });
  if (!places) out.unshift({ code: 'empty' });
  return out;
}

// ---------- Templates ----------
export const ZONE_COLORS = ['#f3f1ea', '#4aa8ff', '#ff6b5e', '#4ecb8f', '#c58bff', '#ff9f43', '#35c9c9', '#ff7eb6'];

export const DECOR_NAMES: Record<'stage' | 'bar' | 'entrance' | 'wall' | 'text', L10n> = {
  stage: { ru: 'Сцена', en: 'Stage', he: 'במה' },
  bar: { ru: 'Бар', en: 'Bar', he: 'בר' },
  entrance: { ru: 'Вход', en: 'Entrance', he: 'כניסה' },
  wall: {},
  text: { ru: 'Текст', en: 'Text', he: 'טקסט' },
};

export type TemplateKind = 'theatre' | 'banquet' | 'standing' | 'mixed';

export function templatePlan(kind: TemplateKind): Plan {
  const plan = emptyPlan();
  const zone = (k: Zone['kind'], name: L10n): string => {
    const key = newId();
    plan.zones.push({ key, kind: k, name, color: ZONE_COLORS[plan.zones.length % ZONE_COLORS.length] });
    return key;
  };
  const decor = (type: keyof typeof DECOR_NAMES, x: number, y: number, w: number, h: number) =>
    plan.items.push({ id: newId(), type, x, y, rot: 0, w, h, label: { ...DECOR_NAMES[type] } });
  const rows = (z: string, x: number, y: number, count: number, seats: number, more: Partial<RowsItem> = {}) =>
    plan.items.push({
      id: newId(), type: 'rows', zone: z, x, y, rot: 0,
      rows: Array.from({ length: count }, (_, i) => ({ label: String(i + 1), seats })),
      seatStart: 1, reverse: false, gapX: GAP_X, gapY: GAP_Y, curve: 0, aisles: [], off: [], ...more,
    });
  const table = (z: string, x: number, y: number, label: number) =>
    plan.items.push({ id: newId(), type: 'table', zone: z, x, y, rot: 0, shape: 'round', label: String(label), seats: 8, w: 80, h: 80, off: [] });
  const standing = (z: string, x: number, y: number, w: number, h: number, capacity: number) =>
    plan.items.push({ id: newId(), type: 'standing', zone: z, x, y, rot: 0, w, h, capacity });

  decor('stage', 600, 70, 480, 80);
  if (kind === 'theatre') {
    const parter = zone('seats', { ru: 'Партер', en: 'Stalls', he: 'אולם' });
    const back = zone('seats', { ru: 'Амфитеатр', en: 'Circle', he: 'יציע' });
    rows(parter, 600, 300, 7, 16, { curve: 18, aisles: [8] });
    rows(back, 600, 580, 4, 20, { curve: 18, aisles: [5, 15] });
    decor('entrance', 600, 750, 160, 40);
  } else if (kind === 'banquet') {
    const hall = zone('seats', { ru: 'Зал', en: 'Hall', he: 'אולם' });
    for (let r = 0; r < 3; r++) for (let c = 0; c < 4; c++) table(hall, 270 + c * 220, 240 + r * 175, r * 4 + c + 1);
    decor('bar', 1110, 70, 120, 70);
    decor('entrance', 600, 750, 160, 40);
  } else if (kind === 'standing') {
    const floor = zone('standing', { ru: 'Танцпол', en: 'Dance floor', he: 'רחבה' });
    standing(floor, 600, 370, 760, 420, 300);
    decor('bar', 1100, 370, 90, 260);
    decor('entrance', 600, 660, 160, 40);
  } else {
    const fan = zone('standing', { ru: 'Фан-зона', en: 'Fan zone', he: 'רחבת מעריצים' });
    const parter = zone('seats', { ru: 'Партер', en: 'Stalls', he: 'אולם' });
    const vip = zone('seats', { ru: 'VIP-столы', en: 'VIP tables', he: 'שולחנות VIP' });
    standing(fan, 600, 200, 480, 120, 80);
    rows(parter, 600, 420, 6, 14, { aisles: [7] });
    for (let i = 0; i < 3; i++) {
      table(vip, 150, 250 + i * 175, i + 1);
      table(vip, 1050, 250 + i * 175, i + 4);
    }
    decor('bar', 600, 640, 260, 60);
    decor('entrance', 600, 750, 160, 40);
  }
  return plan;
}
