import { useState } from 'preact/hooks';
import { adminEvents, makePromos } from '../../lib/api';
import { money, tr, dateTime } from '../../lib/format';
import type { AdminEvent } from '../../lib/types';
import { excel } from './excel';
import { Sales } from './Sales';
import { allRows, copy, fromWall, num, run, shortDate, table } from './lib';
import { Act, Field, Loading, checked, confirmBox, useLoad, val } from './ui';

interface Promo { id: string; code: string; event_id: string | null; percent: number | null; amount: number | null; max_uses: number | null; valid_until: string | null; active: boolean; note: string; created_at: string }

const discount = (p: { percent: number | null; amount: number | null }) => (p.percent != null ? `${Number(p.percent)}%` : money(Number(p.amount)));

/** The «Скидки» page: sales, then promo codes. sale = the event to start a new sale for. */
export function Promos({ sale }: { sale?: string }) {
  const data = useLoad(async () => {
    const [promos, used, events] = await Promise.all([
      allRows<Promo>(() => table('promo_codes').select('*').order('created_at', { ascending: false }).order('id')),
      allRows<{ promo_id: string }>(() => table('orders').select('id,promo_id').not('promo_id', 'is', null).eq('status', 'active').order('id')),
      adminEvents(),
    ]);
    const uses = new Map<string, number>();
    for (const o of used) uses.set(o.promo_id, (uses.get(o.promo_id) ?? 0) + 1);
    return { promos, uses, events };
  }, []);
  const [q, setQ] = useState('');
  const [limit, setLimit] = useState(100);
  if (!data.data) return <Loading state={data} />;
  const { promos, uses, events } = data.data;
  const eventName = (id: string | null) => {
    if (!id) return 'все мероприятия';
    const e = events.find((x) => x.id === id);
    return e ? `${tr(e.title, 'ru')} (${shortDate(e.starts_at).split(',')[0]})` : 'мероприятие';
  };
  const found = promos.filter((p) => `${p.code} ${p.note}`.toLowerCase().includes(q.trim().toLowerCase()));
  const state = (p: Promo) => !p.active ? 'выключен'
    : p.valid_until && Date.parse(p.valid_until) < Date.now() ? 'срок прошёл'
    : p.max_uses && (uses.get(p.id) ?? 0) >= p.max_uses ? 'использован' : 'действует';
  return (
    <>
      <div class="ad-head"><h1>Скидки</h1></div>
      <Sales events={events} preset={sale} />
      <h2 class="ad-part">Промокоды</h2>
      <NewPromo events={events} reload={data.reload} />
      <Field label="Поиск по коду или заметке"><input type="search" value={q} onInput={(e) => setQ(val(e))} /></Field>
      {!found.length ? <p class="ad-note">{promos.length ? 'Ничего не нашлось.' : 'Промокодов пока нет.'}</p> : (
        <div class="ad-scroll">
          <table class="ad-table ad-stack">
            <thead><tr><th>Код</th><th>Скидка</th><th>Мероприятие</th><th>Использован</th><th>Действует до</th><th>Заметка</th><th>Состояние</th><th>Действия</th></tr></thead>
            <tbody>
              {found.slice(0, limit).map((p) => (
                <tr key={p.id} class={state(p) === 'действует' ? '' : 'ad-off'}>
                  <td data-label="Код" class="ad-strong ad-nowrap">{p.code}</td>
                  <td data-label="Скидка" class="ad-nowrap">{discount(p)}</td>
                  <td data-label="Мероприятие">{eventName(p.event_id)}</td>
                  <td data-label="Использован" class="ad-nowrap">{uses.get(p.id) ?? 0}{p.max_uses ? ` из ${p.max_uses}` : ', без лимита'}</td>
                  <td data-label="Действует до">{p.valid_until ? dateTime(p.valid_until, 'ru') : 'без срока'}</td>
                  <td data-label="Заметка">{p.note}</td>
                  <td data-label="Состояние">{state(p)}</td>
                  <td>
                    <div class="ad-actions">
                      <Act done={p.active ? 'Выключен' : 'Включён'} run={async () => {
                        await run(table('promo_codes').update({ active: !p.active }).eq('id', p.id));
                        await data.reload();
                      }}>{p.active ? 'Выключить' : 'Включить'}</Act>
                      {!uses.get(p.id) && <Act kind="quiet" done="Удалён" run={async () => {
                        if (!(await confirmBox({ title: 'Удалить промокод?', text: p.code, ok: 'Удалить', danger: true }))) return false;
                        await run(table('promo_codes').delete().eq('id', p.id));
                        await data.reload();
                      }}>Удалить</Act>}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {found.length > limit && <button type="button" class="ad-btn" onClick={() => setLimit(limit + 200)}>Показать ещё (осталось {found.length - limit})</button>}
    </>
  );
}

const CODE = /^[A-Z0-9][A-Z0-9-]{2,29}$/;
const random = () => Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[b % 32]).join('');

function NewPromo({ events, reload }: { events: AdminEvent[]; reload: () => Promise<void> }) {
  const [batch, setBatch] = useState(false);
  const [f, setF] = useState({ code: '', prefix: '', count: '20', kind: 'percent' as 'percent' | 'amount', value: '', event_id: '', max: '', until: '', note: '' });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [made, setMade] = useState<{ codes: string[]; discount: string } | null>(null);
  const set = (p: Partial<typeof f>) => setF((o) => ({ ...o, ...p }));
  const upcoming = events.filter((e) => !e.starts_at || Date.parse(e.starts_at) > Date.now() - 86400000);

  const create = async () => {
    const e: Record<string, string> = {};
    const value = num(f.value);
    if (value == null || value <= 0 || (f.kind === 'percent' && value > 100)) e.value = f.kind === 'percent' ? 'От 1 до 100.' : 'Сумма больше нуля.';
    const code = f.code.trim().toUpperCase();
    const prefix = f.prefix.trim().toUpperCase();
    const count = Number(f.count);
    if (batch) {
      if (!Number.isInteger(count) || count < 1 || count > 500) e.count = 'От 1 до 500.';
      if (prefix && !/^[A-Z0-9][A-Z0-9-]{0,11}$/.test(prefix)) e.prefix = 'Латинские буквы, цифры и дефис, до 12 знаков.';
    } else {
      if (code && !CODE.test(code)) e.code = 'От 3 до 30 знаков: латинские буквы, цифры, дефис.';
      if (f.max.trim() && !(Number.isInteger(Number(f.max)) && Number(f.max) > 0)) e.max = 'Целое число больше нуля или пусто.';
    }
    setErrors(e);
    if (Object.keys(e).length) return false;
    const common = {
      percent: f.kind === 'percent' ? value : null, amount: f.kind === 'amount' ? value : null,
      event_id: f.event_id || null, valid_until: f.until ? fromWall(f.until, '23:59') : null, note: f.note.trim(),
    };
    if (batch) {
      const codes = await makePromos({ count, prefix, ...common });
      setMade({ codes, discount: discount(common) });
    } else {
      const own = code || random();
      try {
        await run(table('promo_codes').insert({ code: own, max_uses: f.max.trim() ? Number(f.max) : null, ...common }));
      } catch (x) {
        if (/duplicate|unique/i.test(String(x))) { setErrors({ code: 'Такой код уже есть.' }); return false; }
        throw x;
      }
      setMade({ codes: [own], discount: discount(common) });
      set({ code: '' });
    }
    await reload();
  };

  return (
    <section class="ad-card">
      <h2>{batch ? 'Пачка одноразовых кодов' : 'Новый промокод'}</h2>
      <label class="ad-check"><input type="checkbox" checked={batch} onChange={(e) => { setBatch(checked(e)); setErrors({}); setMade(null); }} /> Сделать сразу много одноразовых кодов</label>
      <form class="ad-grid ad-grid-3" onSubmit={(e) => e.preventDefault()}>
        {batch ? <>
          <Field label="Сколько кодов" error={errors.count}><input inputMode="numeric" value={f.count} onInput={(e) => set({ count: val(e) })} /></Field>
          <Field label="Начало кода" error={errors.prefix} hint="Можно пусто."><input value={f.prefix} autocapitalize="characters" onInput={(e) => set({ prefix: val(e) })} /></Field>
        </> : <>
          <Field label="Код" error={errors.code} hint="Пусто — придумаем сами."><input value={f.code} autocapitalize="characters" spellcheck={false} onInput={(e) => set({ code: val(e) })} /></Field>
          <Field label="Сколько раз можно использовать" error={errors.max} hint="Пусто — без лимита."><input inputMode="numeric" value={f.max} onInput={(e) => set({ max: val(e) })} /></Field>
        </>}
        <Field label="Скидка в">
          <select value={f.kind} onChange={(e) => set({ kind: val(e) as 'percent' | 'amount' })}><option value="percent">процентах</option><option value="amount">шекелях</option></select>
        </Field>
        <Field label={f.kind === 'percent' ? 'Скидка, %' : 'Скидка, ₪'} error={errors.value}><input inputMode="decimal" value={f.value} onInput={(e) => set({ value: val(e) })} /></Field>
        <Field label="Мероприятие">
          <select value={f.event_id} onChange={(e) => set({ event_id: val(e) })}>
            <option value="">Все мероприятия</option>
            {upcoming.map((e) => <option key={e.id} value={e.id}>{tr(e.title, 'ru')} ({shortDate(e.starts_at).split(',')[0]})</option>)}
          </select>
        </Field>
        <Field label="Действует до (включительно)" hint="Пусто — без срока."><input type="date" value={f.until} onInput={(e) => set({ until: val(e) })} /></Field>
        <Field label="Заметка для себя"><input value={f.note} onInput={(e) => set({ note: val(e) })} /></Field>
      </form>
      <div class="ad-actions"><Act kind="main" done="Готово" run={create}>{batch ? 'Создать коды' : 'Создать промокод'}</Act></div>
      {made && (
        <div class="ad-note">
          <p>{made.codes.length > 1 ? `Создано кодов: ${made.codes.length}, скидка ${made.discount}.` : `Код со скидкой ${made.discount}:`}</p>
          <pre class="ad-codes">{made.codes.join('\n')}</pre>
          <div class="ad-actions">
            <Act run={() => copy(made.codes.join('\n'))} done="Скопировано">Скопировать все</Act>
            {made.codes.length > 1 && <Act done="Файл скачан" run={() => excel('promo-codes.xlsx', [{ name: 'Промокоды', head: [['Код', 24], ['Скидка', 12]], rows: made.codes.map((c) => [c, made.discount]) }])}>Скачать Excel</Act>}
          </div>
        </div>
      )}
    </section>
  );
}
