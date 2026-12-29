// Editing operations on a plan. Pure: they return new objects and never change old ones.
import { itemBounds, itemSeats, newId } from '../../lib/plan';
import type { Plan, PlanItem, RowsItem } from '../../lib/types';

const RU = 'АБВГДЕЖЗИКЛМНОПРСТУФХЦЧШЭЮЯ';
const EN = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

/** 0 → А, 27 → АА … */
function letters(abc: string, i: number): string {
  return (i >= abc.length ? letters(abc, Math.floor(i / abc.length) - 1) : '') + abc[i % abc.length];
}

/** `n` row labels starting at `first`: a number, a Russian letter or a Latin one. */
export function labelsFrom(first: string, n: number): string[] {
  const f = first.trim().toUpperCase();
  const abc = RU.includes(f[0]) ? RU : EN.includes(f[0]) ? EN : null;
  if (abc && [...f].every((c) => abc.includes(c))) {
    const from = [...f].reduce((v, c) => v * abc.length + abc.indexOf(c) + 1, 0) - 1;
    return Array.from({ length: n }, (_, i) => letters(abc, from + i));
  }
  const num = parseInt(f, 10);
  return Array.from({ length: n }, (_, i) => String((Number.isFinite(num) ? num : 1) + i));
}

/** Labels that go on after the rows the zone already has. */
export function nextRowLabels(items: PlanItem[], zone: string, n: number): string[] {
  const used = items.flatMap((it) => (it.type === 'rows' && it.zone === zone ? it.rows.map((r) => r.label) : []));
  if (!used.length) return labelsFrom('1', n);
  const nums = used.map(Number).filter(Number.isFinite);
  if (nums.length) return labelsFrom(String(Math.max(...nums) + 1), n);
  const rank = (s: string) => s.length * 100000 + s.charCodeAt(s.length - 1);
  const last = used.reduce((a, b) => (rank(b) > rank(a) ? b : a));
  return labelsFrom(last, n + 1).slice(1);
}

export function nextTableNumber(items: PlanItem[]): number {
  return 1 + Math.max(0, ...items.map((it) => (it.type === 'table' ? parseInt(it.label, 10) || 0 : 0)));
}

/** Drop closed-seat keys that no longer point at a seat. */
export function pruneOff(it: PlanItem): PlanItem {
  if ((it.type !== 'rows' && it.type !== 'table') || !it.off.length) return it;
  const keys = new Set(itemSeats(it).map((s) => s.key));
  return it.off.every((k) => keys.has(k)) ? it : { ...it, off: it.off.filter((k) => keys.has(k)) };
}

export function setRowCount(it: RowsItem, count: number): RowsItem {
  if (count <= it.rows.length) return pruneOff({ ...it, rows: it.rows.slice(0, count) }) as RowsItem;
  const last = it.rows[it.rows.length - 1] ?? { label: '0', seats: 10 };
  const labels = labelsFrom(last.label, count - it.rows.length + 1).slice(1);
  return { ...it, rows: [...it.rows, ...labels.map((label) => ({ label, seats: last.seats }))] };
}

/** Copies with new ids, moved by (dx, dy); row labels and table numbers go on where the plan ends. */
export function cloneItems(plan: Plan, items: PlanItem[], dx: number, dy: number): PlanItem[] {
  const all = [...plan.items];
  return items.map((src) => {
    const id = newId();
    let it = { ...src, id, x: src.x + dx, y: src.y + dy } as PlanItem;
    if (it.type === 'rows' || it.type === 'table') it = { ...it, off: it.off.map((k) => id + k.slice(k.indexOf(':'))) };
    if (it.type === 'rows') {
      const { zone } = it;
      const used = new Set(all.flatMap((o) => (o.type === 'rows' && o.zone === zone ? o.rows.map((r) => r.label) : [])));
      if (it.rows.some((r) => used.has(r.label))) {
        const labels = nextRowLabels(all, zone, it.rows.length);
        it = { ...it, rows: it.rows.map((r, i) => ({ ...r, label: labels[i] })) };
      }
    } else if (it.type === 'table') {
      const { label } = it;
      if (all.some((o) => o.type === 'table' && o.label === label)) it = { ...it, label: String(nextTableNumber(all)) };
    }
    all.push(it);
    return it;
  });
}

export type AlignHow = 'column' | 'line' | 'left' | 'top' | 'spreadX' | 'spreadY';

export function alignItems(plan: Plan, ids: string[], how: AlignHow): Plan {
  const sel = plan.items.filter((it) => ids.includes(it.id));
  if (sel.length < 2) return plan;
  const boxes = new Map(sel.map((it) => [it.id, itemBounds(it)]));
  const move = new Map<string, { x?: number; y?: number }>();
  const mid = (vals: number[]) => Math.round((Math.min(...vals) + Math.max(...vals)) / 2);
  if (how === 'column' || how === 'line') {
    const k = how === 'column' ? 'x' : 'y';
    const c = mid(sel.map((it) => it[k]));
    for (const it of sel) move.set(it.id, { [k]: c });
  } else if (how === 'left' || how === 'top') {
    const k = how === 'left' ? 'x' : 'y';
    const edge = Math.min(...[...boxes.values()].map((b) => b[k]));
    for (const it of sel) move.set(it.id, { [k]: it[k] + edge - boxes.get(it.id)![k] });
  } else {
    const k = how === 'spreadX' ? 'x' : 'y';
    const order = [...sel].sort((a, b) => a[k] - b[k]);
    const from = order[0][k], step = (order[order.length - 1][k] - from) / (order.length - 1);
    order.forEach((it, i) => move.set(it.id, { [k]: Math.round(from + step * i) }));
  }
  return { ...plan, items: plan.items.map((it) => (move.has(it.id) ? ({ ...it, ...move.get(it.id) } as PlanItem) : it)) };
}
