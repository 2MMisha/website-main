// The hall as a buyer sees it: zoom, pan, pick seats and standing zones.
import { memo } from 'preact/compat';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { Lang } from '../../lib/config';
import { SEAT_R, planBounds, planSeats, rotate } from '../../lib/plan';
import type { Plan, PlanSeat, StandingItem } from '../../lib/types';
import { ItemShape, RowLabels, SeatDot, l10n } from './draw';
import './plan.css';

type State = 'free' | 'busy' | 'picked';
export interface PlanViewProps {
  plan: Plan;
  lang: Lang;
  seatState?: (s: PlanSeat) => State;
  onSeat?: (s: PlanSeat) => void;
  onZone?: (zoneKey: string) => void;
  zoneNote?: (zoneKey: string) => string | undefined;
  pickedZones?: Record<string, number>;
  height?: string;
}

const T = {
  ru: { row: 'ряд', table: 'стол', seat: 'место', free: 'свободно', busy: 'занято', picked: 'выбрано', in: 'Увеличить', out: 'Уменьшить', fit: 'Весь зал', hall: 'Схема зала' },
  en: { row: 'row', table: 'table', seat: 'seat', free: 'available', busy: 'taken', picked: 'selected', in: 'Zoom in', out: 'Zoom out', fit: 'Whole hall', hall: 'Hall plan' },
  he: { row: 'שורה', table: 'שולחן', seat: 'מושב', free: 'פנוי', busy: 'תפוס', picked: 'נבחר', in: 'הגדלה', out: 'הקטנה', fit: 'כל האולם', hall: 'מפת האולם' },
};

interface SeatProps { s: PlanSeat; state: State; color: string; name: string; tab: boolean; onFocus: (s: PlanSeat) => void }
const Seat = memo(function Seat({ s, state, color, name, tab, onFocus }: SeatProps) {
  return (
    <g class="pl-seat" role="button" tabIndex={tab ? 0 : -1} aria-label={name} aria-disabled={state === 'busy'} aria-pressed={state === 'picked'}
      data-key={s.key} data-state={state} onFocus={() => onFocus(s)}>
      <circle class="pl-ring" cx={s.x} cy={s.y} r={SEAT_R + 4} />
      <SeatDot x={s.x} y={s.y} state={state} color={color} num={s.seat} />
    </g>
  );
}, (a, b) => a.s === b.s && a.state === b.state && a.color === b.color && a.name === b.name && a.tab === b.tab);

export default function PlanView(props: PlanViewProps) {
  const { plan, lang } = props;
  const t = T[lang];
  const latest = useRef(props);
  latest.current = props;

  const bounds = useMemo(() => planBounds(plan), [plan]);
  const seats = useMemo(() => planSeats(plan), [plan]);
  const byKey = useMemo(() => new Map(seats.map((s) => [s.key, s])), [seats]);
  const zones = useMemo(() => new Map(plan.zones.map((z) => [z.key, z])), [plan]);
  const stateOf = (s: PlanSeat): State => (s.off ? 'busy' : latest.current.seatState?.(s) ?? 'free');

  const [focusKey, setFocusKey] = useState<string>();
  const tabKey = focusKey && byKey.has(focusKey) ? focusKey : (seats.find((s) => stateOf(s) !== 'busy') ?? seats[0])?.key;

  const svg = useRef<SVGSVGElement>(null);
  const view = useRef({ z: 1, cx: 0, cy: 0 });

  /** Pixels per plan unit at zoom 1, and the biggest zoom. */
  const metrics = () => {
    const el = svg.current!;
    const w = el.clientWidth || 1, h = el.clientHeight || 1;
    const base = Math.min(w / bounds.w, h / bounds.h);
    return { w, h, base, zMax: Math.max(2, 2.6 / base) };
  };
  const apply = () => {
    const el = svg.current;
    if (!el) return;
    const { w, h, base, zMax } = metrics();
    const v = view.current;
    v.z = Math.min(zMax, Math.max(1, v.z));
    const scale = base * v.z;
    const vw = w / scale, vh = h / scale;
    const keep = (c: number, from: number, size: number, seen: number) =>
      seen >= size ? from + size / 2 : Math.min(from + size - seen / 2, Math.max(from + seen / 2, c));
    v.cx = keep(v.cx, bounds.x, bounds.w, vw);
    v.cy = keep(v.cy, bounds.y, bounds.h, vh);
    el.setAttribute('viewBox', `${v.cx - vw / 2} ${v.cy - vh / 2} ${vw} ${vh}`);
    // One finger scrolls the page until the hall is zoomed in.
    el.style.touchAction = v.z > 1.01 ? 'none' : 'pan-y';
    el.classList.toggle('pl-zoomed', v.z > 1.01);
    el.classList.toggle('pl-numbers', scale * SEAT_R >= 9);
  };
  /** Screen point to plan point. */
  const toPlan = (clientX: number, clientY: number) => {
    const r = svg.current!.getBoundingClientRect();
    const scale = metrics().base * view.current.z;
    return { x: view.current.cx + (clientX - r.left - r.width / 2) / scale, y: view.current.cy + (clientY - r.top - r.height / 2) / scale, scale };
  };
  const zoomAt = (factor: number, clientX?: number, clientY?: number) => {
    const v = view.current;
    const { zMax } = metrics();
    const z = Math.min(zMax, Math.max(1, v.z * factor));
    if (clientX !== undefined) {
      const p = toPlan(clientX, clientY!);
      const k = v.z / z;
      v.cx = p.x + (v.cx - p.x) * k;
      v.cy = p.y + (v.cy - p.y) * k;
    }
    v.z = z;
    apply();
  };
  const fit = () => {
    view.current = { z: 1, cx: bounds.x + bounds.w / 2, cy: bounds.y + bounds.h / 2 };
    apply();
  };

  useLayoutEffect(fit, [bounds.x, bounds.y, bounds.w, bounds.h]);

  const tap = (clientX: number, clientY: number, touch: boolean) => {
    const p = toPlan(clientX, clientY);
    const { onSeat, onZone } = latest.current;
    let near: PlanSeat | undefined, nearD = Infinity;
    let open: PlanSeat | undefined, openD = (touch ? 22 : 6) / p.scale + SEAT_R;
    for (const s of seats) {
      const d = Math.hypot(s.x - p.x, s.y - p.y);
      if (d < nearD) { near = s; nearD = d; }
      if (d < openD && stateOf(s) !== 'busy') { open = s; openD = d; }
    }
    if (near && nearD <= SEAT_R) {
      if (stateOf(near) !== 'busy') onSeat?.(near);
      return true;
    }
    const zone = plan.items.find((it): it is StandingItem => {
      if (it.type !== 'standing') return false;
      const l = rotate(p.x - it.x, p.y - it.y, -it.rot);
      return Math.abs(l.x) <= it.w / 2 && Math.abs(l.y) <= it.h / 2;
    });
    if (zone) { onZone?.(zone.zone); return true; }
    if (open) { onSeat?.(open); return true; }
    return false;
  };

  // The listeners are added once; they reach the current plan through this.
  const api = useRef({ metrics, apply, zoomAt, fit, tap });
  api.current = { metrics, apply, zoomAt, fit, tap };

  useEffect(() => {
    const el = svg.current!;
    const pointers = new Map<number, { x: number; y: number }>();
    let start = { x: 0, y: 0 };
    let dragged = false;
    let pending: { x: number; y: number; timer: number; run: () => void } | null = null;
    const flush = () => {
      if (!pending) return;
      clearTimeout(pending.timer);
      const run = pending.run;
      pending = null;
      run();
    };
    const spread = () => {
      const [a, b] = [...pointers.values()];
      return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, d: Math.hypot(a.x - b.x, a.y - b.y) || 1 };
    };
    const down = (e: PointerEvent) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      if (e.isPrimary) { pointers.clear(); dragged = false; start = { x: e.clientX, y: e.clientY }; }
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pointers.size > 1) { dragged = true; if (pending) { clearTimeout(pending.timer); pending = null; } }
    };
    const move = (e: PointerEvent) => {
      const old = pointers.get(e.pointerId);
      if (!old) return;
      const before = pointers.size > 1 ? spread() : null;
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (!dragged && Math.hypot(e.clientX - start.x, e.clientY - start.y) > 8) dragged = true;
      if (!dragged) return;
      el.setPointerCapture(e.pointerId);
      const scale = api.current.metrics().base * view.current.z;
      if (before) {
        const now = spread();
        view.current.cx -= (now.x - before.x) / scale;
        view.current.cy -= (now.y - before.y) / scale;
        api.current.zoomAt(now.d / before.d, now.x, now.y);
      } else {
        view.current.cx -= (e.clientX - old.x) / scale;
        view.current.cy -= (e.clientY - old.y) / scale;
        api.current.apply();
      }
    };
    const up = (e: PointerEvent) => {
      if (!pointers.delete(e.pointerId) || dragged || pointers.size) return;
      const { clientX: x, clientY: y } = e;
      const zoomIn = () => (view.current.z * 2 < api.current.metrics().zMax ? api.current.zoomAt(2.5, x, y) : api.current.fit());
      if (e.pointerType === 'mouse') {
        if (!api.current.tap(x, y, false) && e.detail !== 1) zoomIn();
        return;
      }
      // A finger may be starting a double tap, so the pick waits a moment.
      if (pending && Math.hypot(x - pending.x, y - pending.y) < 30) {
        clearTimeout(pending.timer);
        pending = null;
        zoomIn();
        return;
      }
      flush();
      pending = { x, y, run: () => api.current.tap(x, y, true), timer: window.setTimeout(flush, 260) };
    };
    const cancel = (e: PointerEvent) => { pointers.delete(e.pointerId); dragged = true; };
    const dbl = (e: MouseEvent) => {
      if ((e as PointerEvent).pointerType === 'touch') return;
      if (!(e.target as Element).closest('.pl-seat, .pl-zone')) api.current.zoomAt(2, e.clientX, e.clientY);
    };
    const wheel = (e: WheelEvent) => {
      // Zoomed all the way out, scrolling down goes on scrolling the page.
      if (e.deltaY > 0 && view.current.z <= 1.001 && !e.ctrlKey) return;
      e.preventDefault();
      api.current.zoomAt(Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0018)), e.clientX, e.clientY);
    };
    const touchmove = (e: TouchEvent) => { if (e.touches.length > 1) e.preventDefault(); };
    el.addEventListener('pointerdown', down);
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', cancel);
    el.addEventListener('dblclick', dbl);
    el.addEventListener('wheel', wheel, { passive: false });
    el.addEventListener('touchmove', touchmove, { passive: false });
    const watch = new ResizeObserver(() => api.current.apply());
    watch.observe(el);
    return () => {
      if (pending) clearTimeout(pending.timer);
      watch.disconnect();
      el.removeEventListener('pointerdown', down);
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', cancel);
      el.removeEventListener('dblclick', dbl);
      el.removeEventListener('wheel', wheel);
      el.removeEventListener('touchmove', touchmove);
    };
  }, []);

  const focusSeat = (s: PlanSeat) => {
    setFocusKey(s.key);
    const { w, h, base } = metrics();
    const v = view.current;
    if (Math.abs(s.x - v.cx) > w / (base * v.z) / 2 - SEAT_R || Math.abs(s.y - v.cy) > h / (base * v.z) / 2 - SEAT_R) {
      v.cx = s.x;
      v.cy = s.y;
      apply();
    }
  };
  const focusRef = useRef(focusSeat);
  focusRef.current = focusSeat;
  const onFocus = useMemo(() => (s: PlanSeat) => focusRef.current(s), []);

  const key = (e: KeyboardEvent) => {
    if (e.key === '+' || e.key === '=') return zoomAt(1.4);
    if (e.key === '-') return zoomAt(1 / 1.4);
    if (e.key === '0') return fit();
    const el = e.target as Element;
    const zone = el.getAttribute('data-zone');
    const s = byKey.get(el.getAttribute('data-key') ?? '');
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      if (zone) latest.current.onZone?.(zone);
      else if (s && stateOf(s) !== 'busy') latest.current.onSeat?.(s);
      return;
    }
    const dir = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if (!dir || !s) return;
    e.preventDefault();
    let best: PlanSeat | undefined, score = Infinity;
    for (const o of seats) {
      const along = (o.x - s.x) * dir[0] + (o.y - s.y) * dir[1];
      const aside = Math.abs((o.x - s.x) * dir[1] - (o.y - s.y) * dir[0]);
      if (along < 8 || aside > along * 2.5) continue;
      if (along + aside * 2 < score) { best = o; score = along + aside * 2; }
    }
    if (best) svg.current!.querySelector<SVGGElement>(`[data-key="${best.key}"]`)?.focus({ preventScroll: true });
  };

  // A screen reader "click" comes without pointer events.
  const click = (e: MouseEvent) => {
    if (e.detail) return;
    const el = (e.target as Element).closest('[data-key], [data-zone]');
    const zone = el?.getAttribute('data-zone');
    const s = byKey.get(el?.getAttribute('data-key') ?? '');
    if (zone) props.onZone?.(zone);
    else if (s && stateOf(s) !== 'busy') props.onSeat?.(s);
  };

  const seatName = (s: PlanSeat, state: State) =>
    `${l10n(zones.get(s.zone)?.name, lang)}, ${s.place === 'row' ? t.row : t.table} ${s.row}, ${t.seat} ${s.seat}, ${t[state]}`;

  return (
    <div class="pl-view" style={{ height: props.height }} data-fixed={props.height ? '' : undefined}>
      <div class="pl-frame" style={{ aspectRatio: `${bounds.w} / ${bounds.h}` }}>
      <svg ref={svg} class="pl-svg" direction="ltr" role="group" aria-label={t.hall} onKeyDown={key} onClick={click}>
        {plan.items.map((it) => {
          if (it.type === 'rows') return <RowLabels key={it.id} it={it} />;
          if (it.type !== 'standing') return <ItemShape key={it.id} it={it} color={it.type === 'table' ? zones.get(it.zone)?.color ?? '#888888' : ''} lang={lang} />;
          const zone = zones.get(it.zone);
          const name = l10n(zone?.name, lang);
          const note = props.zoneNote?.(it.zone);
          const picked = props.pickedZones?.[it.zone] ?? 0;
          const count = picked ? `✓ ${t.picked}: ${picked}` : '';
          return (
            <g key={it.id} class={picked ? 'pl-zone pl-zone-picked' : 'pl-zone'} role="button" tabIndex={0} data-zone={it.zone}
              aria-label={[name, note, count].filter(Boolean).join(', ')}>
              <ItemShape it={it} color={zone?.color ?? '#888888'} lang={lang} lines={[name, note ?? '', count]} />
            </g>
          );
        })}
        {seats.map((s) => {
          const state = stateOf(s);
          return <Seat key={s.key} s={s} state={state} color={zones.get(s.zone)?.color ?? '#888888'} name={seatName(s, state)} tab={s.key === tabKey} onFocus={onFocus} />;
        })}
      </svg>
      </div>
      {/* Below the drawing, so the buttons never hide a seat. */}
      <div class="pl-zoom">
        <button type="button" onClick={() => zoomAt(1.6)} aria-label={t.in} title={t.in}>+</button>
        <button type="button" onClick={() => zoomAt(1 / 1.6)} aria-label={t.out} title={t.out}>−</button>
        <button type="button" onClick={fit} aria-label={t.fit} title={t.fit}>
          <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M1 5V1h4M11 1h4v4M15 11v4h-4M5 15H1v-4" fill="none" stroke="currentColor" stroke-width="2" /></svg>
        </button>
      </div>
    </div>
  );
}
