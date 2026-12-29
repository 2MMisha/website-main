// Side panel of the editor: the selected item, zones and problems. Interface in Russian.
import type { ComponentChildren } from 'preact';
import { memo } from 'preact/compat';
import { checkPlan, newId, planSeats, standingCapacity, zoneSeatCount, ZONE_COLORS, type Problem } from '../../lib/plan';
import type { Lang } from '../../lib/config';
import type { Plan, PlanItem, RowsItem, TableItem, Zone } from '../../lib/types';
import { l10n } from './draw';
import { labelsFrom, pruneOff, setRowCount } from './ops';

/** commit: one undo step. preview: shown while a slider or picker is still moving. */
export interface Edit {
  commit: (p: Plan) => void;
  preview: (p: Plan) => void;
}

export function Num({ label, value, min, max, onSet }: { label: string; value: number; min: number; max: number; onSet: (n: number) => void }) {
  return (
    <label class="pl-f">
      {label}
      <input type="number" inputMode="numeric" value={value} min={min} max={max}
        onChange={(e) => {
          const el = e.currentTarget;
          const n = Math.min(max, Math.max(min, Math.round(Number(el.value))));
          const ok = el.value !== '' && Number.isFinite(n);
          el.value = String(ok ? n : value);
          if (ok && n !== value) onSet(n);
        }} />
    </label>
  );
}

export function Text({ label, value, dir, onSet }: { label: string; value: string; dir?: 'rtl' | 'ltr'; onSet: (s: string) => void }) {
  return (
    <label class="pl-f">
      {label}
      <input type="text" value={value} dir={dir} maxLength={60} onChange={(e) => onSet(e.currentTarget.value.trim())} />
    </label>
  );
}

const LANG_FIELDS: [Lang, string][] = [['ru', 'RU'], ['en', 'EN'], ['he', 'HE']];

export const zoneName = (z: Zone | undefined) => l10n(z?.name, 'ru') || 'без названия';

export function itemName(it: PlanItem): string {
  if (it.type === 'rows') {
    const r = it.rows;
    return r.length > 1 ? `Ряды ${r[0].label}–${r[r.length - 1].label}` : `Ряд ${r[0]?.label ?? ''}`;
  }
  if (it.type === 'table') return `Стол ${it.label}`;
  if (it.type === 'shape') return l10n(it.label, 'ru') || (it.look === 'floor' ? 'Стены зала' : 'Фигура');
  const names = { standing: 'Зона входа', stage: 'Сцена', bar: 'Бар', entrance: 'Вход (дверь)', wall: 'Стена', text: 'Текст' };
  return names[it.type];
}

export function addZone(plan: Plan, kind: Zone['kind']): [Plan, string] {
  const key = newId();
  const n = plan.zones.filter((z) => z.kind === kind).length + 1;
  const name = kind === 'seats'
    ? { ru: `Зона ${n}`, en: `Zone ${n}`, he: `אזור ${n}` }
    : { ru: `Вход ${n}`, en: `Entry ${n}`, he: `כניסה ${n}` };
  const taken = new Set(plan.zones.map((z) => z.color));
  const color = ZONE_COLORS.find((c) => !taken.has(c)) ?? ZONE_COLORS[plan.zones.length % ZONE_COLORS.length];
  return [{ ...plan, zones: [...plan.zones, { key, kind, name, color }] }, key];
}

const Box = ({ title, children }: { title: string; children: ComponentChildren }) => (
  <div class="pl-box"><h4>{title}</h4>{children}</div>
);

export function ItemPanel({ plan, item, edit }: { plan: Plan; item: PlanItem; edit: Edit }) {
  const put = (next: PlanItem, base = plan) => ({ ...base, items: base.items.map((it) => (it.id === next.id ? next : it)) });
  const set = (patch: object) => edit.commit(put(pruneOff({ ...item, ...patch } as PlanItem)));
  const seated = item.type === 'rows' || item.type === 'table';

  const zonePick = (seated || item.type === 'standing') && (
    <label class="pl-f">
      Зона
      <select value={item.zone} onChange={(e) => {
        const v = e.currentTarget.value;
        if (v !== '+') return set({ zone: v });
        const [next, key] = addZone(plan, seated ? 'seats' : 'standing');
        edit.commit(put({ ...item, zone: key }, next));
      }}>
        {!plan.zones.some((z) => z.key === item.zone) && <option value={item.zone}>— не выбрана —</option>}
        {plan.zones.filter((z) => (z.kind === 'seats') === seated).map((z) => <option key={z.key} value={z.key}>{zoneName(z)}</option>)}
        <option value="+">+ новая зона</option>
      </select>
    </label>
  );

  return (
    <Box title={itemName(item)}>
      {zonePick}
      {item.type === 'rows' && <RowsFields item={item} set={set} preview={(patch) => edit.preview(put({ ...item, ...patch }))} />}
      {item.type === 'table' && <TableFields item={item} set={set} />}
      {item.type === 'standing' && <Num label="Лимит людей" value={item.capacity} min={0} max={100000} onSet={(capacity) => set({ capacity })} />}
      {(item.type === 'standing' || (item.type !== 'rows' && item.type !== 'table')) && (
        <div class="pl-grid2">
          <Num label="Ширина" value={item.w} min={6} max={5000} onSet={(w) => set({ w })} />
          <Num label="Высота" value={item.h} min={6} max={5000} onSet={(h) => set({ h })} />
        </div>
      )}
      {(item.type === 'stage' || item.type === 'bar' || item.type === 'entrance' || item.type === 'wall' || item.type === 'text' || item.type === 'shape') && (
        <>
          {LANG_FIELDS.map(([l, name]) => (
            <Text key={l} label={`Подпись ${name}`} dir={l === 'he' ? 'rtl' : 'ltr'} value={item.label[l] ?? ''}
              onSet={(v) => set({ label: { ...item.label, [l]: v } })} />
          ))}
        </>
      )}
      <Num label="Поворот, °" value={Math.round(item.rot)} min={-360} max={360} onSet={(rot) => set({ rot })} />
    </Box>
  );
}

function RowsFields({ item, set, preview }: { item: RowsItem; set: (p: Partial<RowsItem>) => void; preview: (p: Partial<RowsItem>) => void }) {
  const counts = item.rows.map((r) => r.seats);
  const same = counts.every((n) => n === counts[0]);
  const relabel = (first: string) => {
    const labels = labelsFrom(first, item.rows.length);
    set({ rows: item.rows.map((r, i) => ({ ...r, label: labels[i] })) });
  };
  return (
    <>
      <div class="pl-grid2">
        <Num label="Рядов" value={item.rows.length} min={1} max={60} onSet={(n) => set(setRowCount(item, n))} />
        <Num label={same ? 'Мест в ряду' : 'Мест (разное)'} value={Math.max(0, ...counts)} min={1} max={100}
          onSet={(seats) => set({ rows: item.rows.map((r) => ({ ...r, seats })) })} />
        <Text label="Первый ряд" value={item.rows[0]?.label ?? '1'} onSet={(v) => v && relabel(v)} />
        <Num label="Первое место №" value={item.seatStart} min={0} max={9999} onSet={(seatStart) => set({ seatStart })} />
      </div>
      <div class="pl-grid3" role="group" aria-label="Обозначение рядов">
        <button type="button" onClick={() => relabel('1')}>1, 2, 3</button>
        <button type="button" onClick={() => relabel('А')}>А, Б, В</button>
        <button type="button" onClick={() => relabel('A')}>A, B, C</button>
      </div>
      <label class="pl-f">
        Нумерация мест
        <select value={item.reverse ? 'r' : 'l'} onChange={(e) => set({ reverse: e.currentTarget.value === 'r' })}>
          <option value="l">слева направо</option>
          <option value="r">справа налево</option>
        </select>
      </label>
      <label class="pl-f">
        Изгиб рядов: {Math.round(item.curve)}
        <input type="range" min={-100} max={100} step={1} value={item.curve}
          onInput={(e) => preview({ curve: Number(e.currentTarget.value) })}
          onChange={(e) => set({ curve: Number(e.currentTarget.value) })} />
      </label>
      <div class="pl-grid2">
        <Num label="Шаг мест" value={item.gapX} min={24} max={200} onSet={(gapX) => set({ gapX })} />
        <Num label="Шаг рядов" value={item.gapY} min={24} max={300} onSet={(gapY) => set({ gapY })} />
      </div>
      <Text label="Проходы после мест №" value={item.aisles.join(', ')}
        onSet={(v) => set({ aisles: v.split(/\D+/).map(Number).filter((n) => n > 0).sort((a, b) => a - b) })} />
      <p class="pl-hint">Номер места по счёту слева, например: 5, 10. Один номер дважды: проход вдвое шире.</p>
      <span class="pl-f">По рядам: название и число мест</span>
      <div class="pl-rowlist">
        {item.rows.map((r, i) => {
          const one = (patch: Partial<typeof r>) => set({ rows: item.rows.map((o, j) => (j === i ? { ...o, ...patch } : o)) });
          return (
            <div class="pl-grid2" key={i}>
              <input type="text" aria-label={`Название ряда ${i + 1}`} value={r.label} maxLength={10} onChange={(e) => one({ label: e.currentTarget.value.trim() })} />
              <input type="number" aria-label={`Мест в ряду ${r.label}`} value={r.seats} min={0} max={100}
                onChange={(e) => one({ seats: Math.min(100, Math.max(0, Math.round(Number(e.currentTarget.value)) || 0)) })} />
            </div>
          );
        })}
      </div>
    </>
  );
}

/** Smallest round table that keeps `n` seats apart. */
export const roundSize = (n: number) => Math.max(40, Math.ceil((n * 30) / Math.PI / 10) * 10 - 30);

function TableFields({ item, set }: { item: TableItem; set: (p: Partial<TableItem>) => void }) {
  return (
    <>
      <div class="pl-grid2">
        <Text label="Номер стола" value={item.label} onSet={(label) => set({ label })} />
        <Num label="Мест" value={item.seats} min={1} max={40} onSet={(seats) => {
          if (item.shape === 'round') {
            const d = Math.max(item.w, roundSize(seats));
            set({ seats, w: d, h: d });
          } else {
            const side = Math.ceil(Math.max(0, seats - 2) / 2) * 30;
            const tall = item.h > item.w;
            set({ seats, ...(tall ? { h: Math.max(item.h, side) } : { w: Math.max(item.w, side) }) });
          }
        }} />
      </div>
      <label class="pl-f">
        Форма
        <select value={item.shape} onChange={(e) => {
          const shape = e.currentTarget.value as TableItem['shape'];
          set(shape === 'round' ? { shape, w: roundSize(item.seats), h: roundSize(item.seats) } : { shape, w: Math.max(120, Math.ceil((item.seats - 2) / 2) * 30), h: 60 });
        }}>
          <option value="round">круглый</option>
          <option value="rect">прямоугольный</option>
        </select>
      </label>
      {item.shape === 'round'
        ? <Num label="Диаметр" value={item.w} min={30} max={600} onSet={(d) => set({ w: d, h: d })} />
        : (
          <div class="pl-grid2">
            <Num label="Ширина" value={item.w} min={30} max={1200} onSet={(w) => set({ w })} />
            <Num label="Высота" value={item.h} min={30} max={1200} onSet={(h) => set({ h })} />
          </div>
        )}
    </>
  );
}

export function ZonesPanel({ plan, edit }: { plan: Plan; edit: Edit }) {
  const put = (key: string, patch: Partial<Zone>) => ({ ...plan, zones: plan.zones.map((z) => (z.key === key ? { ...z, ...patch } : z)) });
  return (
    <Box title="Зоны и цены">
      {plan.zones.map((z) => {
        const used = plan.items.some((it) => 'zone' in it && it.zone === z.key);
        return (
          <div class="pl-zonecard" key={z.key}>
            <div class="pl-line">
              <input type="color" aria-label="Цвет зоны" value={z.color}
                onInput={(e) => edit.preview(put(z.key, { color: e.currentTarget.value }))}
                onChange={(e) => edit.commit(put(z.key, { color: e.currentTarget.value }))} />
              <select aria-label="Тип зоны" value={z.kind} disabled={used} onChange={(e) => edit.commit(put(z.key, { kind: e.currentTarget.value as Zone['kind'] }))}>
                <option value="seats">места</option>
                <option value="standing">вход</option>
              </select>
              <button type="button" disabled={used} title={used ? 'Сначала уберите элементы этой зоны' : 'Удалить зону'} aria-label={`Удалить зону ${zoneName(z)}`}
                onClick={() => edit.commit({ ...plan, zones: plan.zones.filter((o) => o.key !== z.key) })}>×</button>
            </div>
            {LANG_FIELDS.map(([l, name]) => (
              <div class="pl-line" key={l}>
                <span>{name}</span>
                <input type="text" aria-label={`Название зоны ${name}`} dir={l === 'he' ? 'rtl' : 'ltr'} value={z.name[l] ?? ''} maxLength={60}
                  onChange={(e) => edit.commit(put(z.key, { name: { ...z.name, [l]: e.currentTarget.value.trim() } }))} />
              </div>
            ))}
            <p class="pl-hint">{z.kind === 'seats' ? `Мест: ${zoneSeatCount(plan, z.key)}` : `Лимит: ${standingCapacity(plan, z.key)}`}</p>
          </div>
        );
      })}
      <div class="pl-grid2">
        <button type="button" onClick={() => edit.commit(addZone(plan, 'seats')[0])}>+ зона мест</button>
        <button type="button" onClick={() => edit.commit(addZone(plan, 'standing')[0])}>+ зона входа</button>
      </div>
    </Box>
  );
}

function problemText(plan: Plan, p: Problem): string {
  const item = plan.items.find((it) => it.id === p.item);
  const who = item ? itemName(item) : '';
  const zone = `«${zoneName(plan.zones.find((z) => z.key === p.zone))}»`;
  switch (p.code) {
    case 'empty': return 'В зале пока нет ни одного места.';
    case 'zone_empty': return `Зона ${zone}: на схеме для неё ничего нет.`;
    case 'zone_missing': return `${who}: не выбрана зона.`;
    case 'zone_kind': return `${who}: зона ${zone} другого типа (места / вход).`;
    case 'row_dup': return `${who}: в зоне ${zone} уже есть ряд ${p.row}, место ${p.seat}. Измените номер ряда или «Первое место №».`;
    case 'table_dup': return `${who}: в зоне ${zone} уже есть стол с таким номером.`;
    case 'overlap': return `${who}: места накладываются друг на друга.`;
    case 'capacity': return `${who}: не указан лимит людей.`;
  }
}

// Redrawn only when the saved plan changes, not on every step of a drag.
export const Problems = memo(function Problems({ plan, onPick }: { plan: Plan; onPick: (ids: string[]) => void }) {
  const list = checkPlan(plan);
  const total = planSeats(plan).filter((s) => !s.off).length;
  const standing = plan.zones.reduce((n, z) => n + standingCapacity(plan, z.key), 0);
  return (
    <Box title={list.length ? `Проблемы: ${list.length}` : 'Проверка'}>
      <p class="pl-hint">Сидячих мест: {total}. Вход без мест: {standing}.</p>
      {!list.length && <p class="pl-hint">Всё в порядке.</p>}
      <div class="pl-problems pl-box" hidden={!list.length} style={{ border: 0, padding: 0 }}>
        {list.map((p, i) => (
          <button type="button" key={i} onClick={() => onPick(p.item ? [p.item] : plan.items.filter((it) => 'zone' in it && it.zone === p.zone).map((it) => it.id))}>
            {problemText(plan, p)}
          </button>
        ))}
      </div>
    </Box>
  );
}, (a, b) => a.plan === b.plan);
