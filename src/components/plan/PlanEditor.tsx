// Free drawing of a hall plan. Interface in Russian.
import { memo } from 'preact/compat';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import {
  DECOR_NAMES, GAP_X, GAP_Y, SEAT_R, corners, emptyPlan, itemBounds, itemSeats, localBox, newId, planBounds, rotate,
  templatePlan, toWorld, type Pt, type TemplateKind,
} from '../../lib/plan';
import type { Plan, PlanItem } from '../../lib/types';
import { ItemShape, RowLabels, SeatDot, shapePath } from './draw';
import { alignItems, cloneItems, nextRowLabels, nextTableNumber, type AlignHow } from './ops';
import { ItemPanel, Num, Problems, ZonesPanel, addZone, roundSize, zoneName, type Edit } from './panels';
import './plan.css';

const GRID = 10;
const snap = (v: number) => Math.round(v / GRID) * GRID;
const centi = (v: number) => Math.round(v * 100) / 100;

type Mode = 'select' | 'pan' | 'seats';
type Kind = 'stage' | 'rows' | 'round' | 'rect' | 'standing' | 'bar' | 'entrance' | 'wall' | 'text';
const ADD: [Kind, string][] = [
  ['stage', 'Сцена'], ['rows', 'Ряды'], ['round', 'Круглый стол'], ['rect', 'Прямой стол'], ['standing', 'Зона входа'],
  ['bar', 'Бар'], ['entrance', 'Дверь'], ['wall', 'Стена'], ['text', 'Текст'],
];

type Gesture =
  | { t: 'move'; id: string; base: Plan; from: Pt; ids: string[]; dragged: boolean; drop?: boolean }
  | { t: 'rotate'; base: Plan; from: number; c: Pt; ids: string[]; dragged: boolean }
  | { t: 'resize'; base: Plan; id: string; hx: number; hy: number; dragged: boolean }
  | { t: 'band'; from: Pt; keep: string[]; dragged: boolean }
  | { t: 'pan'; dragged: boolean; tap: (() => void) | null }
  | { t: 'pinch'; dragged: boolean };

const ItemView = memo(function ItemView({ it, color, lines, grab }: { it: PlanItem; color: string; lines?: string[]; grab: number }) {
  const b = localBox(it);
  // Thin things (walls) still get a target a finger or a mouse can hit.
  const w = Math.max(b.w, grab), h = Math.max(b.h, grab);
  const seats = itemSeats(it);
  // Rows are taken by the rows themselves: the box of an arc would cover the rows next to it.
  const tracks = new Map<string, string>();
  if (it.type === 'rows') seats.forEach((s, i) => {
    const row = s.key.split(':')[1], d = tracks.get(row) ?? '', prev = seats[i - 1];
    // An aisle is free for whatever stands in it.
    const on = d && Math.hypot(s.x - prev.x, s.y - prev.y) < it.gapX * 1.5;
    tracks.set(row, `${d}${on ? 'L' : 'M'}${s.x} ${s.y}`);
  });
  return (
    <g class="pl-item" data-id={it.id}>
      {it.type === 'rows' && [...tracks].map(([row, d]) => <path key={row} class="pl-outline" d={d} stroke-width={Math.max(2 * SEAT_R, Math.min(it.gapY, 60), grab)} stroke-linecap="square" />)}
      {it.type === 'shape'
        // By its line too: the walls stand around everything else.
        ? <path class="pl-outline" d={shapePath(it)} stroke-width={grab} transform={`translate(${it.x} ${it.y}) rotate(${it.rot})`} />
        : it.type !== 'rows' && <rect class="pl-grab" x={b.x - (w - b.w) / 2} y={b.y - (h - b.h) / 2} width={w} height={h} transform={`translate(${it.x} ${it.y}) rotate(${it.rot})`} />}
      <ItemShape it={it} color={color} lang="ru" lines={lines} />
      {it.type === 'rows' && <RowLabels it={it} />}
      {seats.map((s) => (
        <g class="pl-seat pl-numbers" key={s.key}><SeatDot x={s.x} y={s.y} state={s.off ? 'off' : 'free'} color={color} num={s.seat} /></g>
      ))}
    </g>
  );
});

export default function PlanEditor({ value, onChange }: { value: Plan; onChange: (p: Plan) => void }) {
  const [, setTick] = useState(0);
  const redraw = () => setTick((n) => n + 1);
  const history = useRef({ seen: value, now: value, past: [] as Plan[], future: [] as Plan[], tag: '', at: 0 });
  const h = history.current;
  // A plan that did not come from this editor starts a new history.
  if (value !== h.seen) {
    h.seen = value;
    if (value !== h.now) {
      if (JSON.stringify(value) !== JSON.stringify(h.now)) { h.past = []; h.future = []; }
      h.now = value;
    }
  }
  const draft = useRef<Plan | null>(null);
  const plan = draft.current ?? h.now;

  const [selected, setSelected] = useState<string[]>([]);
  const sel = selected.filter((id) => plan.items.some((it) => it.id === id));
  const selRef = useRef(sel);
  selRef.current = sel;
  const select = (ids: string[]) => { selRef.current = ids; setSelected(ids); };
  const [mode, setMode] = useState<Mode>('select');
  const [many, setMany] = useState(false);
  const [bulk, setBulk] = useState(false);
  const [guides, setGuides] = useState<{ x?: number; y?: number }>({});
  const [band, setBand] = useState<[Pt, Pt] | null>(null);
  const [view, setView] = useState<{ cx: number; cy: number; s: number } | null>(null); // null = fit
  const [size, setSize] = useState({ w: 800, h: 600 });

  const show = (p: Plan) => { draft.current = p; redraw(); };
  const emit = (p: Plan) => { h.now = p; draft.current = null; redraw(); onChange(p); };
  /** One undo step; steps with the same tag in quick succession merge. */
  const commit = (next: Plan, tag = '') => {
    if (next === h.now) { draft.current = null; redraw(); return; }
    if (!(tag && tag === h.tag && Date.now() - h.at < 800)) h.past = [...h.past.slice(-99), h.now];
    h.tag = tag;
    h.at = Date.now();
    h.future = [];
    emit(next);
  };
  const step = (from: 'past' | 'future') => {
    const p = h[from].pop();
    if (!p) return;
    h[from === 'past' ? 'future' : 'past'].push(h.now);
    h.tag = '';
    emit(p);
  };
  const edit: Edit = { commit, preview: show };

  // ---------- View ----------
  const svg = useRef<SVGSVGElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const fitted = () => {
    const b = plan.items.length ? planBounds(plan) : { x: 0, y: 0, w: plan.w, h: plan.h };
    const x = Math.min(0, b.x), y = Math.min(0, b.y);
    const w = Math.max(plan.w, b.x + b.w) - x, ht = Math.max(plan.h, b.y + b.h) - y;
    return { cx: x + w / 2, cy: y + ht / 2, s: Math.min(size.w / (w + 40), size.h / (ht + 40)) };
  };
  const v = view ?? fitted();
  const viewRef = useRef(v);
  viewRef.current = v;
  const putView = (next: { cx: number; cy: number; s: number }) => { viewRef.current = next; setView(next); };
  const toPlan = (clientX: number, clientY: number): Pt => {
    const r = svg.current!.getBoundingClientRect();
    const { cx, cy, s } = viewRef.current;
    return { x: cx + (clientX - r.left - r.width / 2) / s, y: cy + (clientY - r.top - r.height / 2) / s };
  };
  const zoomAt = (factor: number, clientX?: number, clientY?: number) => {
    const { cx, cy, s } = viewRef.current;
    const ns = Math.min(5, Math.max(0.08, s * factor));
    const p = clientX === undefined ? { x: cx, y: cy } : toPlan(clientX, clientY!);
    putView({ s: ns, cx: p.x + (cx - p.x) * (s / ns), cy: p.y + (cy - p.y) * (s / ns) });
  };
  const zoomRef = useRef(zoomAt);
  zoomRef.current = zoomAt;

  useLayoutEffect(() => {
    const el = svg.current!;
    const measure = () => el.clientWidth && setSize({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    const wheel = (e: WheelEvent) => { e.preventDefault(); zoomRef.current(Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015)), e.clientX, e.clientY); };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => { watch.disconnect(); el.removeEventListener('wheel', wheel); };
  }, []);

  // ---------- Actions ----------
  const withItems = (base: Plan, ids: string[], fn: (it: PlanItem) => PlanItem): Plan =>
    ({ ...base, items: base.items.map((it) => (ids.includes(it.id) ? fn(it) : it)) });

  const zoneFor = (base: Plan, kind: 'seats' | 'standing'): [Plan, string] => {
    const z = base.zones.find((o) => o.kind === kind);
    return z ? [base, z.key] : addZone(base, kind);
  };

  const add = (kind: Kind) => {
    let p = h.now;
    let x = snap(viewRef.current.cx), y = snap(viewRef.current.cy);
    while (p.items.some((it) => Math.abs(it.x - x) < 20 && Math.abs(it.y - y) < 20)) { x += 40; y += 40; }
    const base = { id: newId(), x, y, rot: 0 };
    let item: PlanItem;
    if (kind === 'rows' || kind === 'round' || kind === 'rect') {
      const [next, zone] = zoneFor(p, 'seats');
      p = next;
      if (kind === 'rows') {
        item = {
          ...base, type: 'rows', zone, rows: nextRowLabels(p.items, zone, 5).map((label) => ({ label, seats: 10 })),
          seatStart: 1, reverse: false, gapX: GAP_X, gapY: GAP_Y, curve: 0, aisles: [], off: [],
        };
      } else {
        const seats = kind === 'round' ? 8 : 6;
        const [w, ht] = kind === 'round' ? [roundSize(10), roundSize(10)] : [120, 60];
        item = { ...base, type: 'table', zone, shape: kind, label: String(nextTableNumber(p.items)), seats, w, h: ht, off: [] };
      }
    } else if (kind === 'standing') {
      const [next, zone] = zoneFor(p, 'standing');
      p = next;
      item = { ...base, type: 'standing', zone, w: 320, h: 200, capacity: 100 };
    } else {
      const [w, ht] = { stage: [420, 90], bar: [200, 60], entrance: [140, 40], wall: [300, 12], text: [200, 40] }[kind];
      item = { ...base, type: kind, w, h: ht, label: { ...DECOR_NAMES[kind] } };
    }
    commit({ ...p, items: [...p.items, item] });
    select([item.id]);
    setMode('select');
  };

  const addTables = (e: Event) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget as HTMLFormElement);
    const n = (k: string, min: number, max: number) => Math.min(max, Math.max(min, Math.round(Number(f.get(k))) || min));
    const cols = n('cols', 1, 20), lines = n('lines', 1, 20), seats = n('seats', 1, 40);
    const shape = f.get('shape') === 'rect' ? 'rect' : 'round';
    const [w, ht] = shape === 'round' ? [roundSize(Math.max(seats, 8)), roundSize(Math.max(seats, 8))] : [Math.max(120, Math.ceil((seats - 2) / 2) * 30), 60];
    const dx = w + 110, dy = ht + 100;
    const [p, zone] = zoneFor(h.now, 'seats');
    const first = nextTableNumber(p.items);
    const { cx, cy } = viewRef.current;
    const items: PlanItem[] = Array.from({ length: cols * lines }, (_, i) => ({
      id: newId(), type: 'table' as const, zone, shape: shape as 'round' | 'rect', label: String(first + i), seats, w, h: ht, rot: 0, off: [],
      x: snap(cx + ((i % cols) - (cols - 1) / 2) * dx), y: snap(cy + (Math.floor(i / cols) - (lines - 1) / 2) * dy),
    }));
    // Over something already there? Then the whole block goes underneath the plan.
    const taken = p.items.map(itemBounds);
    const boxes = items.map(itemBounds);
    const hit = boxes.some((a) => taken.some((b) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y));
    let height = p.h;
    if (hit) {
      const by = snap(Math.max(...taken.map((b) => b.y + b.h)) + 60 - Math.min(...boxes.map((b) => b.y)));
      for (const it of items) it.y += by;
      height = Math.max(p.h, Math.ceil(Math.max(...boxes.map((b) => b.y + b.h)) + by + 40));
    }
    commit({ ...p, h: height, items: [...p.items, ...items] });
    select(items.map((it) => it.id));
    setBulk(false);
    setMode('select');
    setView(null);
  };

  const remove = () => {
    if (!selRef.current.length) return;
    commit({ ...h.now, items: h.now.items.filter((it) => !selRef.current.includes(it.id)) });
    select([]);
  };
  const insert = (items: PlanItem[]) => {
    const copies = cloneItems(h.now, items, 30, 30);
    commit({ ...h.now, items: [...h.now.items, ...copies] });
    select(copies.map((it) => it.id));
    return copies;
  };
  const chosen = () => h.now.items.filter((it) => selRef.current.includes(it.id));
  const clipboard = useRef<PlanItem[]>([]);
  const duplicate = () => { if (selRef.current.length) insert(chosen()); };
  const paste = () => { if (clipboard.current.length) clipboard.current = insert(clipboard.current); };

  const template = (kind: string) => {
    if (!kind) return;
    commit(kind === 'empty' ? emptyPlan() : templatePlan(kind as TemplateKind));
    select([]);
    setView(null);
  };

  const space = useRef(false);
  const key = (e: KeyboardEvent) => {
    const el = e.target as HTMLElement;
    if (el.matches('input, select, textarea')) return;
    const mod = e.ctrlKey || e.metaKey;
    // e.code, so the shortcuts work with a Russian or Hebrew keyboard layout.
    if (mod && e.code === 'KeyZ') step(e.shiftKey ? 'future' : 'past');
    else if (mod && e.code === 'KeyY') step('future');
    else if (mod && e.code === 'KeyC') { if (sel.length) clipboard.current = chosen(); }
    else if (mod && e.code === 'KeyX') { if (sel.length) { clipboard.current = chosen(); remove(); } }
    else if (mod && e.code === 'KeyV') paste();
    else if (mod && e.code === 'KeyD') duplicate();
    else if (mod && e.code === 'KeyA') select(h.now.items.map((it) => it.id));
    else if (e.key === 'Delete' || e.key === 'Backspace') remove();
    else if (e.key === 'Escape') { select([]); setMode('select'); }
    else if (e.code === 'Space') {
      if (el.matches('button')) return;
      space.current = true;
    } else if (e.key.startsWith('Arrow') && sel.length) {
      const d = e.shiftKey ? 10 : 1;
      const dx = e.key === 'ArrowLeft' ? -d : e.key === 'ArrowRight' ? d : 0;
      const dy = e.key === 'ArrowUp' ? -d : e.key === 'ArrowDown' ? d : 0;
      commit(withItems(h.now, sel, (it) => ({ ...it, x: centi(it.x + dx), y: centi(it.y + dy) })), `nudge ${sel.join()}`);
    } else return;
    e.preventDefault();
  };

  // ---------- Pointer gestures ----------
  const pointers = useRef(new Map<number, Pt>());
  const gesture = useRef<Gesture | null>(null);
  const startAt = useRef<Pt>({ x: 0, y: 0 });

  const spread = () => {
    const [a, b] = [...pointers.current.values()];
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, d: Math.hypot(a.x - b.x, a.y - b.y) || 1 };
  };

  const toggleSeat = (p: Pt, reach: number) => {
    let best: { item: string; key: string } | undefined, bestD = reach;
    for (const it of h.now.items)
      for (const s of itemSeats(it)) {
        const d = Math.hypot(s.x - p.x, s.y - p.y);
        if (d < bestD) { best = s; bestD = d; }
      }
    if (!best) return;
    const { item, key: seat } = best;
    commit(withItems(h.now, [item], (it) =>
      it.type === 'rows' || it.type === 'table'
        ? { ...it, off: it.off.includes(seat) ? it.off.filter((k) => k !== seat) : [...it.off, seat] }
        : it));
  };

  const down = (e: PointerEvent) => {
    if (e.button === 2) return;
    e.preventDefault();
    // Leaving a field saves it; do that before the selection changes under it.
    (document.activeElement as HTMLElement | null)?.blur?.();
    root.current!.focus({ preventScroll: true });
    if (e.isPrimary) pointers.current.clear();
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    try { svg.current!.setPointerCapture(e.pointerId); } catch { /* the pointer is already gone */ }
    if (pointers.current.size > 1) {
      draft.current = null;
      setGuides({});
      setBand(null);
      gesture.current = { t: 'pinch', dragged: true };
      redraw();
      return;
    }
    startAt.current = { x: e.clientX, y: e.clientY };
    const p = toPlan(e.clientX, e.clientY);
    const base = h.now;
    const ids = selRef.current;
    const touch = e.pointerType !== 'mouse';
    const target = e.target as Element;
    const handle = target.closest('[data-handle]')?.getAttribute('data-handle');
    if (mode === 'pan' || space.current || e.button === 1) {
      gesture.current = { t: 'pan', dragged: false, tap: null };
      return;
    }
    if (mode === 'seats') {
      gesture.current = { t: 'pan', dragged: false, tap: () => toggleSeat(p, Math.max(SEAT_R, (touch ? 22 : 8) / viewRef.current.s)) };
      return;
    }
    if (handle === 'rot') {
      const c = selectionCentre(base, ids);
      gesture.current = { t: 'rotate', base, c, ids, from: Math.atan2(p.y - c.y, p.x - c.x), dragged: false };
      return;
    }
    if (handle) {
      const [hx, hy] = handle.split(',').map(Number);
      gesture.current = { t: 'resize', base, id: ids[0], hx, hy, dragged: false };
      return;
    }
    const id = target.closest('[data-id]')?.getAttribute('data-id');
    if (id) {
      const adding = e.shiftKey || many;
      let next = ids;
      let drop = false;
      if (!ids.includes(id)) next = adding ? [...ids, id] : [id];
      else drop = adding; // taken out on release, unless it was dragged
      select(next);
      gesture.current = { t: 'move', id, base, from: p, ids: next, dragged: false, drop };
    } else if (e.shiftKey || many || !touch) {
      const keep = e.shiftKey || many ? ids : [];
      select(keep);
      gesture.current = { t: 'band', from: p, keep, dragged: false };
    } else {
      gesture.current = { t: 'pan', dragged: false, tap: () => select([]) };
    }
  };

  const move = (e: PointerEvent) => {
    const g = gesture.current;
    const old = pointers.current.get(e.pointerId);
    if (!g || !old) return;
    const before = g.t === 'pinch' && pointers.current.size > 1 ? spread() : null;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (!g.dragged && Math.hypot(e.clientX - startAt.current.x, e.clientY - startAt.current.y) < 5) return;
    const first = !g.dragged;
    g.dragged = true;
    const { s } = viewRef.current;
    if (g.t === 'pinch') {
      if (!before) return;
      const now = spread();
      const { cx, cy } = viewRef.current;
      putView({ s, cx: cx - (now.x - before.x) / s, cy: cy - (now.y - before.y) / s });
      zoomAt(now.d / before.d, now.x, now.y);
      return;
    }
    if (g.t === 'pan') {
      const from = first ? startAt.current : old;
      const { cx, cy } = viewRef.current;
      putView({ s, cx: cx - (e.clientX - from.x) / s, cy: cy - (e.clientY - from.y) / s });
      return;
    }
    const p = toPlan(e.clientX, e.clientY);
    if (g.t === 'band') {
      setBand([g.from, p]);
      const x0 = Math.min(g.from.x, p.x), x1 = Math.max(g.from.x, p.x), y0 = Math.min(g.from.y, p.y), y1 = Math.max(g.from.y, p.y);
      const inside = h.now.items.filter((it) => {
        const b = itemBounds(it);
        return b.x < x1 && b.x + b.w > x0 && b.y < y1 && b.y + b.h > y0;
      }).map((it) => it.id);
      select([...new Set([...g.keep, ...inside])]);
      return;
    }
    if (g.t === 'move') {
      const lead = g.base.items.find((it) => it.id === g.id)!;
      let x = lead.x + p.x - g.from.x, y = lead.y + p.y - g.from.y;
      const found: { x?: number; y?: number } = {};
      if (!e.altKey) {
        // Other items' centres first, then the grid.
        const near = (v0: number, all: number[]) => {
          let best: number | undefined, d = 8 / s;
          for (const c of all) if (Math.abs(c - v0) < d) { best = c; d = Math.abs(c - v0); }
          return best;
        };
        const others = g.base.items.filter((it) => !g.ids.includes(it.id));
        found.x = near(x, [...others.map((it) => it.x), g.base.w / 2]);
        found.y = near(y, [...others.map((it) => it.y), g.base.h / 2]);
        x = found.x ?? snap(x);
        y = found.y ?? snap(y);
      }
      const dx = x - lead.x, dy = y - lead.y;
      setGuides(found);
      show(withItems(g.base, g.ids, (it) => ({ ...it, x: centi(it.x + dx), y: centi(it.y + dy) })));
      return;
    }
    if (g.t === 'rotate') {
      let turn = ((Math.atan2(p.y - g.c.y, p.x - g.c.x) - g.from) * 180) / Math.PI;
      if (!e.shiftKey) {
        const one = g.ids.length === 1 ? g.base.items.find((it) => it.id === g.ids[0])!.rot : 0;
        turn = Math.round((one + turn) / 15) * 15 - one;
      }
      show(withItems(g.base, g.ids, (it) => {
        const r = g.ids.length > 1 ? rotate(it.x - g.c.x, it.y - g.c.y, turn) : { x: 0, y: 0 };
        const rot = ((Math.round(it.rot + turn) % 360) + 360) % 360;
        return g.ids.length > 1 ? { ...it, rot, x: centi(g.c.x + r.x), y: centi(g.c.y + r.y) } : { ...it, rot };
      }));
      return;
    }
    show(withItems(g.base, [g.id], (it) => {
      if (it.type === 'rows') return it;
      const l = rotate(p.x - it.x, p.y - it.y, -it.rot);
      const min = it.type === 'table' ? 30 : it.type === 'standing' ? 40 : 10;
      const height = it.type === 'table' && it.shape === 'round' ? it.w : it.h;
      const pull = (dir: number, at: number, len: number) => {
        if (!dir) return len;
        const raw = dir * at + len / 2; // distance from the opposite edge
        return Math.max(min, e.altKey ? Math.round(raw) : snap(raw));
      };
      let w = pull(g.hx, l.x, it.w), ht = pull(g.hy, l.y, height);
      if (it.type === 'table' && it.shape === 'round') w = ht = g.hx ? w : ht;
      const c = toWorld(it, { x: (g.hx * (w - it.w)) / 2, y: (g.hy * (ht - height)) / 2 });
      return { ...it, w, h: ht, x: c.x, y: c.y };
    }));
  };

  const up = (e: PointerEvent) => {
    if (!pointers.current.delete(e.pointerId)) return;
    const g = gesture.current;
    if (!g || (g.t === 'pinch' && pointers.current.size)) return;
    gesture.current = null;
    setGuides({});
    setBand(null);
    if (e.type === 'pointercancel') { draft.current = null; redraw(); return; }
    if (g.t === 'pan') { if (!g.dragged) g.tap?.(); return; }
    if (g.t === 'move' && !g.dragged) {
      if (g.drop) select(g.ids.filter((id) => id !== g.id));
      else if (!e.shiftKey && !many) select([g.id]);
    }
    if (draft.current) commit(draft.current);
  };

  // ---------- Drawing ----------
  const zones = new Map(plan.zones.map((z) => [z.key, z]));
  const items = plan.items.filter((it) => sel.includes(it.id));
  const one = items.length === 1 ? items[0] : null;
  const px = 1 / v.s;
  const vb = `${v.cx - size.w / 2 / v.s} ${v.cy - size.h / 2 / v.s} ${size.w / v.s} ${size.h / v.s}`;

  const handles: { id: string; at: Pt; grab: number }[] = [];
  let stem: [Pt, Pt] | null = null;
  if (one && mode === 'select') {
    const b = localBox(one);
    const grab = Math.min(18, Math.max(9, (Math.min(b.w, b.h) * v.s) / 3)) * px;
    const top = toWorld(one, { x: b.x + b.w / 2, y: b.y });
    const knob = toWorld(one, { x: b.x + b.w / 2, y: b.y - 34 * px });
    stem = [top, knob];
    handles.push({ id: 'rot', at: knob, grab: 18 * px });
    if (one.type !== 'rows') {
      const edges = Math.min(b.w, b.h) * v.s > 70;
      for (const hy of [-1, 0, 1]) for (const hx of [-1, 0, 1]) {
        if ((!hx && !hy) || (!edges && (!hx || !hy))) continue;
        handles.push({ id: `${hx},${hy}`, at: toWorld(one, { x: (hx * b.w) / 2, y: (hy * b.h) / 2 }), grab });
      }
    }
  }
  let group: { x: number; y: number; w: number; h: number } | null = null;
  if (items.length > 1 && mode === 'select') {
    const boxes = items.map(itemBounds);
    const x = Math.min(...boxes.map((b) => b.x)), y = Math.min(...boxes.map((b) => b.y));
    group = { x, y, w: Math.max(...boxes.map((b) => b.x + b.w)) - x, h: Math.max(...boxes.map((b) => b.y + b.h)) - y };
    const top = { x: x + group.w / 2, y };
    const knob = { x: top.x, y: y - 34 * px };
    stem = [top, knob];
    handles.push({ id: 'rot', at: knob, grab: 18 * px });
  }

  const modeButton = (m: Mode, label: string) => (
    <button type="button" aria-pressed={mode === m} onClick={() => setMode(mode === m ? 'select' : m)}>{label}</button>
  );

  return (
    <div class={`pl-editor pl-mode-${mode}`} ref={root} tabIndex={-1} dir="ltr" lang="ru" onKeyDown={key}
      onKeyUp={(e) => { if (e.code === 'Space') space.current = false; }}>
      <div class="pl-bar" role="toolbar" aria-label="Добавить">
        {ADD.map(([kind, label]) => <button type="button" key={kind} onClick={() => add(kind)}>+ {label}</button>)}
        <button type="button" aria-pressed={bulk} onClick={() => setBulk(!bulk)}>Несколько столов</button>
      </div>
      <div class="pl-bar" role="toolbar" aria-label="Действия">
        <button type="button" onClick={() => step('past')} disabled={!h.past.length} title="Ctrl+Z">↶ Отменить</button>
        <button type="button" onClick={() => step('future')} disabled={!h.future.length} title="Ctrl+Shift+Z">↷ Вернуть</button>
        <span class="pl-sep" />
        <button type="button" onClick={duplicate} disabled={!sel.length} title="Ctrl+D">Дублировать</button>
        <button type="button" onClick={remove} disabled={!sel.length} title="Delete">Удалить</button>
        <span class="pl-sep" />
        <button type="button" aria-pressed={many} onClick={() => setMany(!many)} title="Или Shift-клик">Выбрать несколько</button>
        {modeButton('seats', 'Закрыть места')}
        {modeButton('pan', '✋ Двигать вид')}
        <button type="button" onClick={() => zoomAt(1 / 1.3)} aria-label="Уменьшить">−</button>
        <button type="button" onClick={() => zoomAt(1.3)} aria-label="Увеличить">+</button>
        <button type="button" onClick={() => setView(null)}>Весь зал</button>
        <span class="pl-sep" />
        <select aria-label="Начать с шаблона" style={{ width: 'auto' }} value="" onChange={(e) => { template(e.currentTarget.value); e.currentTarget.value = ''; }}>
          <option value="">Начать с шаблона…</option>
          <option value="theatre">Театр</option>
          <option value="banquet">Банкет</option>
          <option value="standing">Только вход</option>
          <option value="mixed">Смешанный</option>
          <option value="empty">Пустой зал</option>
        </select>
      </div>
      {mode === 'seats' && <p class="pl-hint">Нажмите на место, чтобы закрыть его для продажи или открыть снова.</p>}
      <div class="pl-main">
        <div class="pl-canvas">
          <svg ref={svg} class="pl-svg" viewBox={vb} aria-label="Схема зала" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
            <defs>
              <pattern id="pl-grid" width="40" height="40" patternUnits="userSpaceOnUse"><path class="pl-gridline" d="M40 0H0V40" /></pattern>
            </defs>
            <rect class="pl-sheet" width={plan.w} height={plan.h} />
            <rect width={plan.w} height={plan.h} fill="url(#pl-grid)" />
            {plan.items.map((it) => {
              const zone = 'zone' in it ? zones.get(it.zone) : undefined;
              const lines = it.type === 'standing' ? [zoneName(zone), `до ${it.capacity}`] : undefined;
              return <ItemView key={it.id} it={it} color={zone?.color ?? '#888888'} lines={lines} grab={20 * px} />;
            })}
            {items.map((it) => <polygon key={it.id} class="pl-selbox" points={corners(it).map((p) => `${p.x},${p.y}`).join(' ')} />)}
            {group && <rect class="pl-selbox" x={group.x} y={group.y} width={group.w} height={group.h} stroke-dasharray="6 4" />}
            {stem && <line class="pl-selbox" x1={stem[0].x} y1={stem[0].y} x2={stem[1].x} y2={stem[1].y} />}
            {handles.map((hd) => (
              <g key={hd.id} data-handle={hd.id} style={{ cursor: hd.id === 'rot' ? 'grab' : 'pointer' }}>
                <circle class="pl-grab" cx={hd.at.x} cy={hd.at.y} r={hd.grab} />
                <circle class="pl-handle" cx={hd.at.x} cy={hd.at.y} r={(hd.id === 'rot' ? 7 : 5) * px} />
              </g>
            ))}
            {guides.x !== undefined && <line class="pl-guide" x1={guides.x} x2={guides.x} y1={-5000} y2={10000} />}
            {guides.y !== undefined && <line class="pl-guide" y1={guides.y} y2={guides.y} x1={-5000} x2={10000} />}
            {band && <rect class="pl-band" x={Math.min(band[0].x, band[1].x)} y={Math.min(band[0].y, band[1].y)} width={Math.abs(band[1].x - band[0].x)} height={Math.abs(band[1].y - band[0].y)} />}
          </svg>
        </div>
        <div class="pl-side">
          {bulk && (
            <form class="pl-box" onSubmit={addTables}>
              <h4>Несколько столов</h4>
              <div class="pl-grid2">
                <label class="pl-f">Столов в ряду<input name="cols" type="number" min={1} max={20} defaultValue="4" /></label>
                <label class="pl-f">Рядов столов<input name="lines" type="number" min={1} max={20} defaultValue="3" /></label>
                <label class="pl-f">Мест за столом<input name="seats" type="number" min={1} max={40} defaultValue="8" /></label>
                <label class="pl-f">Форма<select name="shape"><option value="round">круглые</option><option value="rect">прямые</option></select></label>
              </div>
              <button type="submit">Поставить столы</button>
            </form>
          )}
          {one && <ItemPanel key={one.id} plan={plan} item={one} edit={edit} />}
          {items.length > 1 && (
            <div class="pl-box">
              <h4>Выбрано: {items.length}</h4>
              <div class="pl-grid2">
                {([['column', 'Центры в столбец'], ['line', 'Центры в строку'], ['left', 'По левому краю'], ['top', 'По верхнему краю'], ['spreadX', 'Равно по ширине'], ['spreadY', 'Равно по высоте']] as [AlignHow, string][])
                  .map(([how, label]) => <button type="button" key={how} onClick={() => commit(alignItems(h.now, sel, how))}>{label}</button>)}
              </div>
              <p class="pl-hint">Стрелки двигают на 1, с Shift на 10.</p>
            </div>
          )}
          {!items.length && (
            <div class="pl-box">
              <h4>Размер холста</h4>
              <div class="pl-grid2">
                <Num label="Ширина" value={plan.w} min={200} max={6000} onSet={(w) => { commit({ ...h.now, w }); setView(null); }} />
                <Num label="Высота" value={plan.h} min={200} max={6000} onSet={(ht) => { commit({ ...h.now, h: ht }); setView(null); }} />
              </div>
              <p class="pl-hint">Выберите элемент, чтобы изменить его. Поворот: ручка сверху (Shift без шага 15°). Без привязки к сетке: Alt.</p>
            </div>
          )}
          <Problems plan={h.now} onPick={(ids) => { select(ids); setMode('select'); }} />
          <ZonesPanel plan={plan} edit={edit} />
        </div>
      </div>
    </div>
  );
}

function selectionCentre(plan: Plan, ids: string[]): Pt {
  const items = plan.items.filter((it) => ids.includes(it.id));
  if (items.length === 1) return { x: items[0].x, y: items[0].y };
  const boxes = items.map(itemBounds);
  return {
    x: (Math.min(...boxes.map((b) => b.x)) + Math.max(...boxes.map((b) => b.x + b.w))) / 2,
    y: (Math.min(...boxes.map((b) => b.y)) + Math.max(...boxes.map((b) => b.y + b.h))) / 2,
  };
}
