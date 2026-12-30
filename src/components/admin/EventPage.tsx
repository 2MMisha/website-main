import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { adminEvent, eventReport } from '../../lib/api';
import { AT_DOOR } from '../../lib/config';
import { dateTime, money, normPhone, seatText, tr } from '../../lib/format';
import { planSeats, standingCapacity } from '../../lib/plan';
import type { AdminEvent, EventReport, PlanSeat, StaffOrder } from '../../lib/types';
import PlanView from '../plan/PlanView';
import { excel } from './excel';
import { METHODS, phoneText, toWall } from './lib';
import { OrderDetails } from './OrderDetails';
import { STATUS, isPast } from './Events';
import { Act, Field, Loading, go, toast, useLoad, val } from './ui';

export function EventPage({ id, tab, orderId }: { id: string; tab: string; orderId?: string }) {
  const data = useLoad(async () => {
    const [event, report] = await Promise.all([adminEvent(id), eventReport(id)]);
    return { event, report };
  }, [id]);
  // New orders arrive while the page is open.
  useEffect(() => {
    const again = () => { if (document.visibilityState === 'visible') void data.reload(); };
    document.addEventListener('visibilitychange', again);
    return () => document.removeEventListener('visibilitychange', again);
  }, [data.reload]);
  const [view, setView] = useState({ q: '', filter: 'all' as Filter });
  if (!data.data) return <Loading state={data} />;
  const { event, report } = data.data;
  const base = `#/events/${id}`;
  const order = orderId ? report.orders.find((o) => o.id === orderId) : undefined;
  const tabs = [['orders', 'Заказы'], ['cash', 'Касса'], ['excel', 'Excel'], ...(event.plan ? [['plan', 'Схема']] : [])];
  const current = tabs.some(([k]) => k === tab) ? tab : 'orders';
  return (
    <>
      <div class="ad-head">
        <div>
          <p class="ad-crumbs"><a href="#/events">Мероприятия</a></p>
          <h1>{tr(event.title, 'ru') || 'Без названия'}</h1>
          <p class="ad-muted">{event.starts_at ? dateTime(event.starts_at, 'ru') : 'Дата не указана'}, {STATUS[event.status].toLowerCase()}</p>
        </div>
        <div class="ad-actions">
          <button type="button" class="ad-btn ad-btn-quiet" onClick={async () => { await data.reload(); toast('Обновлено'); }}>Обновить</button>
          {event.status === 'published' && <>
            <a class="ad-btn ad-btn-main" href={`/staff/?admin&e=${id}`}>Продать билет</a>
            <a class="ad-btn" href={`/staff/?admin&scan&e=${id}`}>Сканировать билеты</a>
          </>}
          {event.status !== 'cancelled' && !isPast(event) && <a class="ad-btn" href={`#/promos/sale/${id}`}>Сделать распродажу</a>}
          <a class="ad-btn" href={`${base}/edit`}>Редактировать</a>
        </div>
      </div>
      {data.error && <p class="ad-note ad-note-bad" role="alert">Не получилось обновить: {data.error}</p>}
      <nav class="ad-tabs" aria-label="Мероприятие">
        {tabs.map(([k, label]) => <a key={k} class="ad-tab" aria-selected={current === k} aria-current={current === k ? 'page' : undefined} href={`${base}/${k}`}>{label}</a>)}
      </nav>
      {current === 'orders' && <Orders base={base} report={report} view={view} setView={setView} />}
      {current === 'cash' && <Cash base={base} report={report} />}
      {current === 'excel' && <Excel event={event} reload={data.reload} />}
      {current === 'plan' && <Scheme base={base} event={event} report={report} />}
      {order && <OrderDetails key={order.id} order={order} event={event} reload={data.reload} onClose={() => go(`${base}/${current}`)} />}
    </>
  );
}

// ---------- Orders ----------
type Filter = 'all' | 'unpaid' | 'contact' | 'paid' | 'entered' | 'cancelled';
const FILTERS: Record<Filter, [string, (o: StaffOrder) => boolean]> = {
  all: ['Все', () => true],
  unpaid: ['Не оплачены', (o) => o.status === 'active' && o.due > 0],
  contact: ['Связаться для оплаты', (o) => o.status === 'active' && o.due > 0 && !!o.pay_by && !AT_DOOR.includes(o.pay_by)],
  paid: ['Оплачены', (o) => o.status === 'active' && o.due <= 0],
  entered: ['Вошли', (o) => o.tickets.some((t) => t.status === 'valid' && t.entered_at)],
  cancelled: ['Отменённые', (o) => o.status === 'cancelled' || o.tickets.some((t) => t.status === 'cancelled')],
};

function matches(o: StaffOrder, q: string) {
  const s = q.trim().toLowerCase();
  if (!s) return true;
  const digits = /^[\d\s+()-]+$/.test(s) ? normPhone(s) : '';
  return [o.name, o.code, o.email, ...o.tickets.map((t) => t.short)].some((v) => v?.toLowerCase().includes(s)) || (digits.length >= 3 && o.phone.includes(digits));
}

const fromText = (o: StaffOrder) => (o.source !== 'staff' ? 'сайт' : o.tickets.some((t) => t.at_door) ? 'касса, цена на месте' : 'касса');

function placesText(o: StaffOrder) {
  const list = o.status === 'cancelled' ? o.tickets : o.tickets.filter((t) => t.status === 'valid');
  const plain = new Map<string, number>();
  const seats: string[] = [];
  for (const t of list) {
    if (t.place) seats.push(seatText(t, 'ru'));
    else plain.set(tr(t.type_name, 'ru'), (plain.get(tr(t.type_name, 'ru')) ?? 0) + 1);
  }
  const all = [...[...plain].map(([name, n]) => `${name} × ${n}`), ...seats];
  return { count: list.length, text: all.length > 4 ? `${all.slice(0, 4).join('; ')}; ещё ${all.length - 4}` : all.join('; ') };
}

function Orders({ base, report, view, setView }: { base: string; report: EventReport; view: { q: string; filter: Filter }; setView: (v: { q: string; filter: Filter }) => void }) {
  const [limit, setLimit] = useState(100);
  const orders = useMemo(() => [...report.orders].sort((a, b) => b.created_at.localeCompare(a.created_at)), [report]);
  const found = orders.filter((o) => FILTERS[view.filter][1](o) && matches(o, view.q));
  const s = report.stats;
  return (
    <>
      <p class="ad-summary">Продано <b>{s.sold}</b>, оплачено <b>{s.paid}</b>, вошли <b>{s.entered}</b>. Собрано <b>{money(s.revenue)}</b>{s.due > 0 && <>, ждём <b class="ad-due">{money(s.due)}</b></>}.</p>
      <Field label="Поиск: имя, телефон, код заказа или билета"><input type="search" value={view.q} onInput={(e) => setView({ ...view, q: val(e) })} /></Field>
      <div class="ad-chips" role="group" aria-label="Фильтр">
        {(Object.keys(FILTERS) as Filter[]).map((k) => (
          <button type="button" key={k} aria-pressed={view.filter === k} onClick={() => setView({ ...view, filter: k })}>{FILTERS[k][0]} <span>{orders.filter(FILTERS[k][1]).length}</span></button>
        ))}
      </div>
      {!found.length ? <p class="ad-note">{orders.length ? 'Ничего не нашлось.' : 'Заказов пока нет.'}</p> : (
        <div class="ad-scroll">
          <table class="ad-table ad-stack">
            <thead><tr><th>Код</th><th>Имя</th><th>Телефон</th><th>Билеты</th><th class="ad-r">Сумма</th><th>Оплата</th><th>Откуда</th><th>Заказан</th><th>Вошли</th></tr></thead>
            <tbody>
              {found.slice(0, limit).map((o) => {
                const p = placesText(o);
                const valid = o.tickets.filter((t) => t.status === 'valid');
                const href = `${base}/orders/${o.id}`;
                return (
                  <tr key={o.id} class={o.status === 'cancelled' ? 'ad-click ad-off' : 'ad-click'} onClick={(e) => { if (!(e.target as Element).closest('a')) go(href); }}>
                    <td data-label="Код"><a class="ad-link" href={href}>{o.code}</a></td>
                    <td data-label="Имя" class="ad-strong">{o.name}</td>
                    <td data-label="Телефон" class="ad-nowrap">{phoneText(o.phone)}</td>
                    <td data-label="Билеты"><b>{p.count}</b> <span class="ad-muted">{p.text}</span></td>
                    <td data-label="Сумма" class="ad-r ad-nowrap">{money(o.total)}</td>
                    <td data-label="Оплата" class="ad-nowrap">{o.status === 'cancelled' ? <span class="ad-muted">отменён</span> : o.due > 0 ? <><b class="ad-due">к оплате {money(o.due)}</b>{o.pay_by && <><br /><span class="ad-muted">{METHODS[o.pay_by].toLowerCase()}{AT_DOOR.includes(o.pay_by) ? ', на входе' : ', связаться'}</span></>}</> : <span class="ad-ok">оплачен</span>}</td>
                    <td data-label="Откуда">{fromText(o)}</td>
                    <td data-label="Заказан" class="ad-nowrap">{toWall(o.created_at).date.slice(5).split('-').reverse().join('.')} {toWall(o.created_at).time}</td>
                    <td data-label="Вошли">{valid.filter((t) => t.entered_at).length} из {valid.length}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {found.length > limit && <button type="button" class="ad-btn" onClick={() => setLimit(limit + 200)}>Показать ещё (осталось {found.length - limit})</button>}
    </>
  );
}

// ---------- Cash ----------
function Cash({ base, report }: { base: string; report: EventReport }) {
  const [limit, setLimit] = useState(100);
  const s = report.stats;
  const door = report.orders.flatMap((o) => o.tickets.filter((t) => t.at_door && t.status === 'valid'));
  const payments = [...report.payments].sort((a, b) => b.created_at.localeCompare(a.created_at));
  return (
    <>
      <dl class="ad-stats">
        <div><dt>Собрано</dt><dd>{money(s.revenue)}</dd></div>
        <div><dt>Ещё к оплате</dt><dd>{money(s.due)}</dd></div>
        <div><dt>Продано билетов</dt><dd>{s.sold}</dd></div>
        <div><dt>Оплачено</dt><dd>{s.paid}</dd></div>
        <div><dt>Вошли</dt><dd>{s.entered}</dd></div>
      </dl>
      {door.length > 0 && <p class="ad-summary">По цене на месте продано <b>{door.length}</b> на <b>{money(door.reduce((n, t) => n + Math.round(t.amount * 100), 0) / 100)}</b>.</p>}
      <h2>По типам билетов</h2>
      <div class="ad-scroll">
        <table class="ad-table ad-stack">
          <thead><tr><th>Билет</th><th class="ad-r">Цена</th><th class="ad-r">Продано</th><th class="ad-r">Лимит</th><th class="ad-r">Оплачено</th><th class="ad-r">Вошли</th></tr></thead>
          <tbody>{report.by_type.map((t, i) => (
            <tr key={i}>
              <td data-label="Билет" class="ad-strong">{tr(t.name, 'ru')}</td><td data-label="Цена" class="ad-r">{money(t.price)}</td><td data-label="Продано" class="ad-r">{t.sold}</td>
              <td data-label="Лимит" class="ad-r">{t.capacity ?? '—'}</td><td data-label="Оплачено" class="ad-r">{t.paid}</td><td data-label="Вошли" class="ad-r">{t.entered}</td>
            </tr>
          ))}</tbody>
        </table>
      </div>
      <h2>Кто принял деньги</h2>
      {!report.by_staff.length ? <p class="ad-note">Оплат пока не было.</p> : (
        <div class="ad-scroll">
          <table class="ad-table ad-stack">
            <thead><tr><th>Сотрудник</th><th>Способ</th><th class="ad-r">Принял</th><th class="ad-r">Вернул</th><th class="ad-r">Итого на руках</th></tr></thead>
            <tbody>{report.by_staff.map((r, i) => (
              <tr key={i}>
                <td data-label="Сотрудник" class="ad-strong">{r.name}</td><td data-label="Способ">{METHODS[r.method]}</td><td data-label="Принял" class="ad-r ad-nowrap">{money(r.payments)}</td>
                <td data-label="Вернул" class="ad-r ad-nowrap">{money(r.refunds)}</td><td data-label="Итого" class="ad-r ad-nowrap"><b>{money(r.total)}</b></td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
      <h2>Все платежи <span class="ad-muted">{payments.length}</span></h2>
      {payments.length > 0 && (
        <div class="ad-scroll">
          <table class="ad-table ad-stack">
            <thead><tr><th>Когда</th><th>Заказ</th><th>Имя</th><th class="ad-r">Сумма</th><th>Способ</th><th>Принял</th><th>Примечание</th></tr></thead>
            <tbody>{payments.slice(0, limit).map((p) => (
              <tr key={p.id}>
                <td data-label="Когда" class="ad-nowrap">{dateTime(p.created_at, 'ru')}</td>
                <td data-label="Заказ"><a class="ad-link" href={`${base}/orders/${p.order_id}`}>{p.order_code}</a></td>
                <td data-label="Имя">{p.order_name}</td>
                <td data-label="Сумма" class="ad-r ad-nowrap">{p.kind === 'refund' ? <b class="ad-due">возврат −{money(p.amount)}</b> : <b>{money(p.amount)}</b>}</td>
                <td data-label="Способ">{METHODS[p.method]}</td>
                <td data-label="Принял">{p.taken_by_name}</td>
                <td data-label="Примечание">{p.note}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
      {payments.length > limit && <button type="button" class="ad-btn" onClick={() => setLimit(limit + 200)}>Показать ещё (осталось {payments.length - limit})</button>}
    </>
  );
}

// ---------- Excel ----------
const when = (iso: string | null) => (iso ? `${toWall(iso).date} ${toWall(iso).time}` : '');

export function excelSheets(report: EventReport) {
  const guests = report.orders.flatMap((o) => o.tickets.map((t) => ({ o, t })))
    .sort((a, b) => Number(a.t.status === 'cancelled') - Number(b.t.status === 'cancelled') || a.o.name.localeCompare(b.o.name, 'ru') || a.t.n - b.t.n);
  return [
    {
      name: 'Гости',
      head: [['Имя', 28], ['Телефон', 16], ['Билет', 22], ['Место', 20], ['Код билета', 12], ['Заказ', 10], ['Сумма, ₪', 10], ['Цена на месте', 13], ['Оплачен', 10], ['Вошёл', 18], ['Статус', 10]] as [string, number][],
      rows: guests.map(({ o, t }) => [o.name, phoneText(o.phone), tr(t.type_name, 'ru'), seatText(t, 'ru'), t.short, o.code, t.amount, t.at_door ? 'да' : '', t.paid ? 'да' : 'нет', when(t.entered_at), t.status === 'valid' ? 'действует' : 'отменён']),
    },
    {
      name: 'Заказы',
      head: [['Заказ', 10], ['Заказан', 18], ['Имя', 28], ['Телефон', 16], ['Email', 28], ['Билетов', 9], ['Сумма, ₪', 10], ['Скидка, ₪', 10], ['Промокод', 14], ['Распродажа', 18], ['К оплате, ₪', 12], ['Откуда', 20], ['Статус', 10], ['Причина отмены', 24]] as [string, number][],
      rows: report.orders.map((o) => [o.code, when(o.created_at), o.name, phoneText(o.phone), o.email, o.tickets.filter((t) => t.status === 'valid').length, o.total, o.discount, o.promo_code, o.sale_name ? tr(o.sale_name, 'ru') || 'распродажа' : '', o.status === 'active' ? o.due : 0, fromText(o), o.status === 'active' ? 'действует' : 'отменён', o.cancel_reason]),
    },
    {
      name: 'Платежи',
      head: [['Когда', 18], ['Заказ', 10], ['Имя', 28], ['Операция', 10], ['Сумма, ₪', 10], ['Способ', 12], ['Принял', 22], ['Примечание', 28]] as [string, number][],
      rows: report.payments.map((p) => [when(p.created_at), p.order_code, p.order_name, p.kind === 'refund' ? 'возврат' : 'оплата', p.kind === 'refund' ? -p.amount : p.amount, METHODS[p.method], p.taken_by_name, p.note]),
    },
  ];
}

function Excel({ event, reload }: { event: AdminEvent; reload: () => Promise<void> }) {
  return (
    <section class="ad-card">
      <h2>Выгрузка в Excel</h2>
      <p>Один файл с тремя листами: «Гости» (строка на каждый билет), «Заказы» и «Платежи».</p>
      <Act kind="main" done="Файл скачан" run={async () => {
        // Fresh numbers, not the ones from when the page was opened.
        const report = await eventReport(event.id);
        await excel(`${event.slug}-${toWall(new Date().toISOString()).date}.xlsx`, excelSheets(report));
        void reload();
      }}>Скачать Excel</Act>
    </section>
  );
}

// ---------- Scheme ----------
type SeatLook = 'unpaid' | 'paid' | 'entered';

function Scheme({ base, event, report }: { base: string; event: AdminEvent; report: EventReport }) {
  const plan = event.plan!;
  const box = useRef<HTMLDivElement>(null);
  const sold = useMemo(() => {
    const out = new Map<string, { order: StaffOrder; look: SeatLook }>();
    for (const o of report.orders)
      for (const t of o.tickets)
        if (t.status === 'valid' && t.seat_key) out.set(t.seat_key, { order: o, look: t.entered_at ? 'entered' : t.paid ? 'paid' : 'unpaid' });
    return out;
  }, [plan, event, report]);
  const busy = useMemo(() => new Set(event.sold_seats), [event]);

  // PlanView knows three looks; the payment colour is marked on top of it.
  useEffect(() => {
    const paint = () => box.current?.querySelectorAll<SVGGElement>('[data-key]').forEach((g) => {
      const s = sold.get(g.dataset.key!);
      const look = s?.look ?? (busy.has(g.dataset.key!) ? 'sold' : '');
      if (g.dataset.ad === look) return;
      g.dataset.ad = look;
      const name = (g.getAttribute('aria-label') ?? '').replace(/, [^,]*$/, '');
      g.setAttribute('aria-label', `${name}, ${{ unpaid: 'не оплачено', paid: 'оплачено', entered: 'вошли', sold: 'продано', '': 'свободно' }[look as SeatLook | 'sold' | '']}${s ? `, ${s.order.name}` : ''}`);
    });
    paint();
    const t = setTimeout(paint, 50);
    return () => clearTimeout(t);
  });

  const count = (look: SeatLook) => [...sold.values()].filter((s) => s.look === look).length;
  const zoneSold = (key: string) => event.types.find((t) => t.zone === key)?.sold ?? 0;
  const open = (s: PlanSeat) => {
    const found = sold.get(s.key);
    if (found) go(`${base}/plan/${found.order.id}`);
    else if (busy.has(s.key)) toast('Место продано: найдите заказ во вкладке «Заказы» по ряду и месту.', true);
  };
  return (
    <>
      <p class="ad-legend">
        <span><i class="ad-dot ad-dot-unpaid" /> не оплачено {count('unpaid')}</span>
        <span><i class="ad-dot ad-dot-paid" /> оплачено {count('paid')}</span>
        <span><i class="ad-dot ad-dot-entered" /> вошли {count('entered')}</span>
        <span>Нажмите на проданное место, чтобы открыть заказ.</span>
      </p>
      <div class="ad-planbox ad-scheme" ref={box}>
        <PlanView plan={plan} lang="ru" seatState={(s) => (busy.has(s.key) ? 'picked' : 'free')} onSeat={open}
          zoneNote={(key) => `продано ${zoneSold(key)} из ${standingCapacity(plan, key)}`} />
      </div>
    </>
  );
}
