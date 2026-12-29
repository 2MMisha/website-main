// Sales: discounts that work by themselves, with limits on time and on the number of tickets.
import { useState } from 'preact/hooks';
import { adminSales } from '../../lib/api';
import type { Lang } from '../../lib/config';
import { dateTime, money, tr } from '../../lib/format';
import { salePrice } from '../../lib/price';
import type { AdminEvent, L10n, Sale } from '../../lib/types';
import { isPast } from './Events';
import { L10nFields } from './L10nFields';
import { LANG_ORDER, fromWall, num, run, shortDate, table, toWall } from './lib';
import { Act, Field, Loading, confirmBox, useLoad, val } from './ui';

type Kind = 'percent' | 'amount' | 'price';

/** 1 билет, 2 билета, 5 билетов. */
const form = (n: number, one: string, few: string, many: string) =>
  n % 10 === 1 && n % 100 !== 11 ? one : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? few : many;
const tickets = (n: number) => `${n} ${form(n, 'билет', 'билета', 'билетов')}`;
/** After «от» and «не больше»: 1 билета, 2 билетов. */
const ofTickets = (n: number) => `${n} ${form(n, 'билета', 'билетов', 'билетов')}`;

const kindOf = (s: Pick<Sale, 'percent' | 'price'>): Kind => (s.percent != null ? 'percent' : s.price != null ? 'price' : 'amount');
const discountText = (kind: Kind, value: number) =>
  kind === 'percent' ? `Скидка ${value}%` : kind === 'amount' ? `Скидка ${money(value)} с билета` : `Новая цена ${money(value)}`;
const saleDiscount = (s: Sale) => discountText(kindOf(s), Number(s.percent ?? s.price ?? s.amount));
const eventTitle = (e: AdminEvent) => tr(e.title, 'ru') || 'Без названия';
const eventLabel = (e: AdminEvent) => `${eventTitle(e)} (${shortDate(e.starts_at).split(',')[0]})`;
const sortedTypes = (e: AdminEvent | undefined) => [...(e?.types ?? [])].sort((a, b) => a.sort - b.sort);

function stateOf(s: Sale, event: AdminEvent | undefined): { text: string; live: boolean } {
  const off = (text: string) => ({ text, live: false });
  const now = Date.now();
  if (!s.active) return off('выключена');
  if (event?.status === 'cancelled') return off('мероприятие отменено');
  if ((s.ends_at && Date.parse(s.ends_at) <= now) || (event && isPast(event))) return off('закончилась');
  if (s.max_tickets != null && s.used >= s.max_tickets) return off('билеты по акции закончились');
  if (s.starts_at && Date.parse(s.starts_at) > now) return { text: `начнётся ${dateTime(s.starts_at, 'ru')}`, live: true };
  return { text: 'идёт', live: true };
}

/** null = the database has no sales yet. */
async function loadSales(): Promise<Sale[] | null> {
  try {
    return await adminSales();
  } catch (e) {
    if (/PGRST20[25]|42P01|42883|schema cache|does not exist/.test(String(e))) return null;
    throw e;
  }
}

export function Sales({ events, preset }: { events: AdminEvent[]; preset?: string }) {
  const data = useLoad(loadSales, []);
  const [editing, setEditing] = useState<Sale | null>(null);
  const [turn, setTurn] = useState(0); // a new number empties the form
  const sales = data.data;
  const done = async () => {
    setEditing(null);
    setTurn((n) => n + 1);
    await data.reload();
  };
  const edit = (s: Sale) => {
    setEditing(s);
    setTurn((n) => n + 1);
    requestAnimationFrame(() => document.getElementById('ad-sale-form')?.scrollIntoView({ block: 'start' }));
  };
  return (
    <>
      <h2 class="ad-part">Распродажи</h2>
      {sales === undefined ? <Loading state={data} /> : sales === null ? <p class="ad-state">Сначала вставьте в Supabase файл с распродажами.</p> : (
        <>
          <p class="ad-muted">Скидка работает сама, без кода. С промокодом она не складывается: покупатель получает то, что выгоднее.</p>
          {data.error && <p class="ad-note ad-note-bad" role="alert">Не получилось обновить: {data.error}</p>}
          <SaleForm key={turn} sale={editing} events={events} preset={preset} done={done} cancel={() => { setEditing(null); setTurn((n) => n + 1); }} />
          <SaleList sales={sales} events={events} edit={edit} reload={data.reload} removed={(id) => { if (editing?.id === id) { setEditing(null); setTurn((n) => n + 1); } }} />
        </>
      )}
    </>
  );
}

function SaleList({ sales, events, edit, reload, removed }: { sales: Sale[]; events: AdminEvent[]; edit: (s: Sale) => void; reload: () => Promise<void>; removed: (id: string) => void }) {
  const [limit, setLimit] = useState(50);
  if (!sales.length) return <p class="ad-note">Распродаж пока нет. Заполните форму выше и нажмите «Создать распродажу».</p>;
  return (
    <>
      <div class="ad-scroll">
        <table class="ad-table ad-stack">
          <thead><tr><th>Распродажа</th><th>Где</th><th>Когда</th><th>Продано по акции</th><th>Покупатели сэкономили</th><th>Состояние</th><th>Действия</th></tr></thead>
          <tbody>
            {sales.slice(0, limit).map((s) => {
              const event = s.event_id ? events.find((e) => e.id === s.event_id) : undefined;
              const state = stateOf(s, event);
              const name = tr(s.name, 'ru');
              const types = s.type_ids.map((id) => tr(event?.types.find((t) => t.id === id)?.name, 'ru') || 'удалённый билет');
              const more = [s.min_qty > 1 && `от ${ofTickets(s.min_qty)} в заказе`, s.per_order && `не больше ${ofTickets(s.per_order)} в заказе`].filter(Boolean).join(', ');
              return (
                <tr key={s.id} class={state.live ? '' : 'ad-off'}>
                  <td data-label="Распродажа">
                    <div>
                      <div class="ad-strong">{name || saleDiscount(s)}</div>
                      {name && <div>{saleDiscount(s)}</div>}
                      {more && <div class="ad-muted">{more}</div>}
                      {s.note && <div class="ad-muted">{s.note}</div>}
                    </div>
                  </td>
                  <td data-label="Где">
                    <div>
                      <div>{!s.event_id ? 'все мероприятия' : event ? eventLabel(event) : 'мероприятие'}</div>
                      <div class="ad-muted">{types.length ? types.join(', ') : 'все билеты'}</div>
                    </div>
                  </td>
                  <td data-label="Когда">
                    {!s.starts_at && !s.ends_at ? 'без срока' : (
                      <div>
                        {s.starts_at && <div>с {dateTime(s.starts_at, 'ru')}</div>}
                        <div>{s.ends_at ? `до ${dateTime(s.ends_at, 'ru')}` : 'без конца'}</div>
                      </div>
                    )}
                  </td>
                  <td data-label="Продано">{s.max_tickets != null ? `продано ${s.used} из ${s.max_tickets}` : `продано ${s.used}, без лимита`}</td>
                  <td data-label="Сэкономили" class="ad-nowrap">{money(Number(s.saved))}</td>
                  <td data-label="Состояние">{state.text}</td>
                  <td>
                    <div class="ad-actions">
                      <button type="button" class="ad-btn" onClick={() => edit(s)}>Изменить</button>
                      <Act done={s.active ? 'Выключена' : 'Включена'} run={async () => {
                        await run(table('sales').update({ active: !s.active }).eq('id', s.id));
                        await reload();
                      }}>{s.active ? 'Выключить' : 'Включить'}</Act>
                      {!s.used && <Act kind="quiet" done="Удалена" run={async () => {
                        if (!(await confirmBox({ title: 'Удалить распродажу?', text: name ? `${name}: ${saleDiscount(s)}` : saleDiscount(s), ok: 'Удалить', danger: true }))) return false;
                        await run(table('sales').delete().eq('id', s.id));
                        removed(s.id);
                        await reload();
                      }}>Удалить</Act>}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {sales.length > limit && <button type="button" class="ad-btn" onClick={() => setLimit(limit + 100)}>Показать ещё (осталось {sales.length - limit})</button>}
    </>
  );
}

function initial(sale: Sale | null, preset: string | undefined, events: AdminEvent[]) {
  const from = toWall(sale?.starts_at);
  const to = toWall(sale?.ends_at);
  const text = (n: number | null | undefined) => (n == null ? '' : String(Number(n)));
  return {
    kind: sale ? kindOf(sale) : ('percent' as Kind),
    value: text(sale?.percent ?? sale?.price ?? sale?.amount),
    event_id: sale ? sale.event_id ?? '' : events.some((e) => e.id === preset) ? preset! : '',
    types: sale?.type_ids ?? [],
    fromDate: from.date, fromTime: from.time, toDate: to.date, toTime: to.time,
    max: text(sale?.max_tickets),
    min: sale && sale.min_qty > 1 ? String(sale.min_qty) : '',
    per: text(sale?.per_order),
    note: sale?.note ?? '',
    name: (sale?.name ?? {}) as L10n,
  };
}

const whole = (s: string) => /^\d{1,6}$/.test(s.trim()) && Number(s) > 0;

function SaleForm({ sale, events, preset, done, cancel }: { sale: Sale | null; events: AdminEvent[]; preset?: string; done: () => Promise<void>; cancel: () => void }) {
  const [start] = useState(() => initial(sale, preset, events));
  const [f, setF] = useState(start);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [lang, setLang] = useState<Lang>('ru');
  const [more, setMore] = useState(!!(start.min || start.per || start.note));
  const set = (p: Partial<typeof f>) => { setF((o) => ({ ...o, ...p })); setErrors({}); };

  const event = events.find((e) => e.id === f.event_id);
  const choice = events.filter((e) => e.id === f.event_id || (e.status !== 'cancelled' && (!e.starts_at || Date.parse(e.starts_at) > Date.now() - 86400000)));
  const types = sortedTypes(event);
  const gone = f.types.filter((id) => !types.some((t) => t.id === id)); // ticked, but no longer in the event
  const chosen = f.types.length ? types.filter((t) => f.types.includes(t.id)) : types;

  // An untouched time keeps the stored moment to the second.
  const startsAt = sale?.starts_at && f.fromDate === start.fromDate && f.fromTime === start.fromTime ? sale.starts_at
    : f.fromDate ? fromWall(f.fromDate, f.fromTime || '00:00') : null;
  const keptEnd = !!sale?.ends_at && f.toDate === start.toDate && f.toTime === start.toTime;
  const endsAt = keptEnd ? sale!.ends_at : f.toDate ? fromWall(f.toDate, f.toTime || '23:59') : null;

  const value = num(f.value);
  const valueError = value == null ? (f.kind === 'percent' ? 'Напишите процент от 1 до 100.' : 'Напишите сумму в шекелях.')
    : f.kind === 'percent' && (value < 1 || value > 100) ? 'От 1 до 100.'
    : f.kind === 'amount' && value <= 0 ? 'Сумма больше нуля.'
    : f.kind === 'price' && value < 0 ? 'Цена не может быть меньше нуля.'
    : value >= 1e6 ? 'Слишком большая сумма.'
    : Math.abs(value * 100 - Math.round(value * 100)) > 1e-6 ? 'Не больше двух знаков после запятой.' : '';

  const quick = (days: number) => {
    const from = Math.max(Date.now(), startsAt ? Date.parse(startsAt) : 0);
    const to = toWall(new Date(from + days * 86400000).toISOString());
    set({ toDate: to.date, toTime: to.time });
  };

  const save = async () => {
    const e: Record<string, string> = {};
    if (valueError) e.value = valueError;
    if (endsAt && startsAt && Date.parse(endsAt) <= Date.parse(startsAt)) e.end = 'Конец должен быть позже начала.';
    else if (endsAt && !keptEnd && Date.parse(endsAt) <= Date.now()) e.end = 'Это время уже прошло.';
    for (const k of ['max', 'min', 'per'] as const) if (f[k].trim() && !whole(f[k])) e[k] = 'Целое число больше нуля или пусто.';
    setErrors(e);
    if (e.min || e.per) setMore(true);
    if (Object.keys(e).length) return false;
    const body = {
      event_id: f.event_id || null,
      type_ids: f.event_id ? [...types.filter((t) => f.types.includes(t.id)).map((t) => t.id), ...gone] : [],
      name: Object.fromEntries(LANG_ORDER.map((l) => [l, f.name[l]?.trim()]).filter(([, v]) => v)) as L10n,
      percent: f.kind === 'percent' ? value : null,
      amount: f.kind === 'amount' ? value : null,
      price: f.kind === 'price' ? value : null,
      starts_at: startsAt, ends_at: endsAt,
      max_tickets: f.max.trim() ? Number(f.max) : null,
      min_qty: f.min.trim() ? Number(f.min) : 1,
      per_order: f.per.trim() ? Number(f.per) : null,
      note: f.note.trim(),
    };
    await run(sale ? table('sales').update(body).eq('id', sale.id) : table('sales').insert(body));
    await done();
  };

  const max = whole(f.max) ? Number(f.max) : null;
  const min = whole(f.min) ? Number(f.min) : 1;
  const per = whole(f.per) ? Number(f.per) : null;
  const notCheaper = f.kind === 'price' && !valueError && event ? chosen.filter((t) => t.price > 0 && value! >= t.price) : [];

  return (
    <section class="ad-card" id="ad-sale-form">
      <h2>{sale ? 'Изменить распродажу' : 'Новая распродажа'}</h2>
      {sale && sale.used > 0 && <p class="ad-note">По этой распродаже уже продано: {tickets(sale.used)}. У купленных билетов цена не изменится.</p>}
      <form onSubmit={(e) => e.preventDefault()}>
        <div class="ad-grid ad-grid-3">
          <Field label="Какая скидка">
            <select value={f.kind} onChange={(e) => set({ kind: val(e) as Kind })}>
              <option value="percent">Процент</option>
              <option value="amount">Минус сумма, ₪</option>
              <option value="price">Новая цена, ₪</option>
            </select>
          </Field>
          <Field label={f.kind === 'percent' ? 'Скидка, %' : f.kind === 'amount' ? 'Минус с каждого билета, ₪' : 'Новая цена билета, ₪'} error={errors.value}>
            <input inputMode="decimal" value={f.value} onInput={(e) => set({ value: val(e) })} />
          </Field>
          <Field label="Где действует">
            <select value={f.event_id} onChange={(e) => set({ event_id: val(e), types: [] })}>
              <option value="">Все мероприятия</option>
              {choice.map((e) => <option key={e.id} value={e.id}>{eventLabel(e)}</option>)}
            </select>
          </Field>
        </div>

        {event && (types.length > 0 || gone.length > 0) && (
          <fieldset class="ad-type">
            <legend>На какие билеты</legend>
            {[...types.map((t) => ({ id: t.id, text: `${tr(t.name, 'ru')}, ${money(t.price)}` })), ...gone.map((id) => ({ id, text: 'удалённый билет' }))].map((t) => (
              <label key={t.id} class="ad-check">
                <input type="checkbox" checked={f.types.includes(t.id)} onChange={() => set({ types: f.types.includes(t.id) ? f.types.filter((x) => x !== t.id) : [...f.types, t.id] })} /> {t.text}
              </label>
            ))}
            <p class="ad-hint ad-gap">Ничего не отмечено: скидка на все билеты.</p>
          </fieldset>
        )}

        <div class="ad-grid">
          <div class="ad-when">
            <Field label="Начало" hint="Пусто: сразу."><input type="date" value={f.fromDate} onInput={(e) => set({ fromDate: val(e), fromTime: val(e) ? f.fromTime || '00:00' : '' })} /></Field>
            <Field label="Время начала"><input type="time" disabled={!f.fromDate} value={f.fromTime} onInput={(e) => set({ fromTime: val(e) })} /></Field>
          </div>
          <div>
            <div class="ad-when">
              <Field label="Конец" error={errors.end} hint="Пусто: без срока."><input type="date" value={f.toDate} onInput={(e) => set({ toDate: val(e), toTime: val(e) ? f.toTime || '23:59' : '' })} /></Field>
              <Field label="Время конца"><input type="time" disabled={!f.toDate} value={f.toTime} onInput={(e) => set({ toTime: val(e) })} /></Field>
            </div>
            <div class="ad-chips" role="group" aria-label="Быстро выбрать конец">
              <button type="button" onClick={() => quick(1)}>24 часа</button>
              <button type="button" onClick={() => quick(3)}>3 дня</button>
              <button type="button" onClick={() => quick(7)}>Неделя</button>
            </div>
          </div>
        </div>

        <Field label="Сколько билетов по акции" error={errors.max} cls="ad-short"
          hint={sale && max != null && sale.used > 0 && max <= sale.used ? `Уже продано ${sale.used}: распродажа сразу закончится.` : 'Пусто: без лимита.'}>
          <input inputMode="numeric" value={f.max} onInput={(e) => set({ max: val(e) })} />
        </Field>

        <details class="ad-more" open={more} onToggle={(e) => setMore((e.currentTarget as HTMLDetailsElement).open)}>
          <summary>Ещё условия</summary>
          <div class="ad-grid ad-grid-3">
            <Field label="От скольких билетов в заказе" error={errors.min} hint="Считаются все билеты заказа. Пусто: от одного."><input inputMode="numeric" value={f.min} onInput={(e) => set({ min: val(e) })} /></Field>
            <Field label="Не больше скольких билетов в одном заказе" error={errors.per} hint="Столько получат скидку. Пусто: без ограничения."><input inputMode="numeric" value={f.per} onInput={(e) => set({ per: val(e) })} /></Field>
            <Field label="Заметка для себя"><input value={f.note} onInput={(e) => set({ note: val(e) })} /></Field>
          </div>
        </details>

        <L10nFields optional lang={lang} onLang={setLang} onChange={(_, name) => set({ name })}
          fields={[{ key: 'name', label: 'Название для покупателей', value: f.name, hint: { ru: 'Необязательно. Например: «Ранняя цена».', en: 'Необязательно. Например: «Early bird».', he: 'Необязательно. Например: «מחיר מוקדם».' }[lang] }]} />
      </form>

      <p class="ad-note" aria-live="polite">{valueError ? 'Напишите размер скидки, и здесь появится, что получится.' : summary({ kind: f.kind, value: value!, event, types: f.types.length ? chosen : null, shown: chosen, startsAt, endsAt, max, min, per })}</p>
      {notCheaper.length > 0 && <p class="ad-state">Новая цена не ниже обычной: {notCheaper.map((t) => `«${tr(t.name, 'ru')}» (${money(t.price)})`).join(', ')}. На такой билет скидки не будет.</p>}
      {event && min > event.max_per_order && <p class="ad-state">На это мероприятие в одном заказе можно купить не больше {ofTickets(event.max_per_order)}. Скидка «от {ofTickets(min)}» не сработает.</p>}

      <div class="ad-actions">
        <Act kind="main" done={sale ? 'Сохранено' : 'Распродажа создана'} run={save}>{sale ? 'Сохранить' : 'Создать распродажу'}</Act>
        {sale && <button type="button" class="ad-btn" onClick={cancel}>Не менять</button>}
      </div>
    </section>
  );
}

type Type = AdminEvent['types'][number];

/** One plain sentence about what will happen. types = the ticked ones, null = all. */
function summary(p: { kind: Kind; value: number; event: AdminEvent | undefined; types: Type[] | null; shown: Type[]; startsAt: string | null; endsAt: string | null; max: number | null; min: number; per: number | null }) {
  const where = !p.event ? 'на все билеты всех мероприятий'
    : !p.types ? `на все билеты «${eventTitle(p.event)}»`
    : `на ${p.types.length === 1 ? 'билет' : 'билеты'} ${p.types.map((t) => `«${tr(t.name, 'ru')}»`).join(', ') || '(удалённые)'} («${eventTitle(p.event)}»)`;
  const starts = p.startsAt && Date.parse(p.startsAt) > Date.now() ? `с ${dateTime(p.startsAt, 'ru')} ` : '';
  const ends = p.endsAt ? `до ${dateTime(p.endsAt, 'ru')}` : 'без срока';
  const limits = [
    p.max != null && (p.max === 1 ? 'только на первый билет' : `на первые ${tickets(p.max)}`),
    p.min > 1 && `при заказе от ${ofTickets(p.min)}`,
    p.per != null && `не больше ${ofTickets(p.per)} в одном заказе`,
  ].filter(Boolean);
  const sale = { id: '', name: {}, percent: p.kind === 'percent' ? p.value : null, amount: p.kind === 'amount' ? p.value : null, price: p.kind === 'price' ? p.value : null, types: [], min_qty: 1, per_order: null, left: null, ends_at: null };
  const paid = p.event ? p.shown.filter((t) => t.price > 0) : [];
  const prices = paid.slice(0, 4).map((t) => `${paid.length > 1 ? `${tr(t.name, 'ru')}: ` : ''}${money(t.price)} → ${money(salePrice(t, [sale], Date.now())?.price ?? t.price)}`);
  return `${discountText(p.kind, p.value)} ${where} ${starts}${ends}${limits.map((l) => `, ${l}`).join('')}.${prices.length ? ` ${prices.join('; ')}${paid.length > 4 ? '; …' : ''}.` : ''}`;
}
