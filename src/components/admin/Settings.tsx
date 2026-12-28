// Settings, and the journal of who did what.
import { useState } from 'preact/hooks';
import { dateTime, money, tr } from '../../lib/format';
import { adminEvents } from '../../lib/api';
import type { L10n } from '../../lib/types';
import type { Lang } from '../../lib/config';
import { L10nFields } from './L10nFields';
import { METHODS, allRows, run, table } from './lib';
import { Act, Field, Loading, useGuard, useLoad, val } from './ui';

interface Row { notify_email: string; pay_note: L10n; mail_ready: boolean; rebuild_ready: boolean }

export function Settings() {
  const data = useLoad(async () => {
    const [s, failed] = await Promise.all([
      table('settings').select('notify_email,pay_note,mail_ready,rebuild_ready').eq('id', 1).single(),
      table('mail_outbox').select('id', { count: 'exact', head: true }).eq('status', 'failed'),
    ]);
    if (s.error) throw new Error(s.error.message);
    if (failed.error) throw new Error(failed.error.message);
    return { row: s.data as Row, failed: failed.count ?? 0 };
  }, []);
  if (!data.data) return <Loading state={data} />;
  return <SettingsForm {...data.data} />;
}

function SettingsForm({ row, failed }: { row: Row; failed: number }) {
  const [email, setEmail] = useState(row.notify_email);
  const [note, setNote] = useState<L10n>(row.pay_note ?? {});
  const [saved, setSaved] = useState(() => JSON.stringify([row.notify_email, row.pay_note ?? {}]));
  const [lang, setLang] = useState<Lang>('ru');
  const [error, setError] = useState('');
  const dirty = JSON.stringify([email, note]) !== saved;
  useGuard(dirty);
  return (
    <>
      <div class="ad-head"><h1>Настройки</h1></div>
      <section class="ad-card">
        <Field label="Email, на который сообщать о новых заказах" error={error} hint="Пусто — не сообщать."><input type="email" value={email} onInput={(e) => setEmail(val(e))} /></Field>
        <h3>Как оплатить (общий текст для всех мероприятий)</h3>
        <L10nFields lang={lang} onLang={setLang} onChange={(_, v) => setNote(v)} fields={[{ key: 'note', label: 'Как оплатить', value: note, rows: 4 }]} />
        <div class="ad-actions">
          <Act kind="main" done="Настройки сохранены" disabled={!dirty} run={async () => {
            if (email.trim() && !/^\S+@\S+\.\S+$/.test(email.trim())) { setError('Проверьте email.'); return false; }
            setError('');
            await run(table('settings').update({ notify_email: email.trim(), pay_note: note }).eq('id', 1));
            setSaved(JSON.stringify([email, note]));
          }}>Сохранить</Act>
        </div>
      </section>
      <section class="ad-card">
        <h2>Что работает</h2>
        <p class={row.mail_ready ? 'ad-state ad-state-on' : 'ad-state'}>
          <b>Письма с билетами.</b> {row.mail_ready ? 'Почта настроена: билеты уходят покупателям на email.' : 'Почта ещё не настроена, письма не отправляются. Отправляйте билеты в WhatsApp из заказа.'}
        </p>
        <p class={row.rebuild_ready ? 'ad-state ad-state-on' : 'ad-state'}>
          <b>Обновление сайта.</b> {row.rebuild_ready ? 'Сайт пересобирается сам после изменений в мероприятиях, это занимает несколько минут.' : 'Быстрое обновление ещё не настроено. Новое мероприятие открывается сразу, но превью ссылки в WhatsApp появится в течение часа или двух.'}
        </p>
        <p class={failed ? 'ad-state' : 'ad-state ad-state-on'}>
          <b>Неотправленные письма.</b> {failed ? `Не удалось отправить: ${failed}. Откройте заказ и отправьте билеты ещё раз или в WhatsApp.` : 'Нет.'}
        </p>
      </section>
    </>
  );
}

// ---------- Journal ----------
interface Entry { id: number; at: string; actor_name: string; action: string; event_id: string | null; order_id: string | null; details: Record<string, unknown> | null }

// Unknown actions are shown as they are stored, so nothing is hidden.
const ACTIONS: Record<string, string> = {
  order: 'Новый заказ', payment: 'Принята оплата', refund: 'Возврат денег', cancel: 'Отмена билетов',
  enter: 'Вход по билету', reset_entry: 'Сброшена отметка входа', resend: 'Билеты отправлены повторно',
  save_event: 'Сохранено мероприятие', delete_event: 'Удалено мероприятие', make_promos: 'Созданы промокоды',
};
const STATUSES: Record<string, string> = { draft: 'черновик', published: 'опубликовано', cancelled: 'отменено' };

function details(d: Entry['details']) {
  if (!d) return '';
  const out: string[] = [];
  const text = (v: unknown) => (typeof v === 'string' || typeof v === 'number' ? String(v) : '');
  if (d.name) out.push(typeof d.name === 'object' ? tr(d.name as L10n, 'ru') : text(d.name));
  if (d.title) out.push(typeof d.title === 'object' ? tr(d.title as L10n, 'ru') : text(d.title));
  if (d.code) out.push(`код ${text(d.code)}`);
  if (d.amount != null) out.push(money(Number(d.amount)));
  if (d.method) out.push(METHODS[d.method as keyof typeof METHODS] ?? text(d.method));
  if (d.count != null) out.push(`штук: ${text(d.count)}`);
  if (d.tickets != null) out.push(`билетов: ${Array.isArray(d.tickets) ? d.tickets.length : text(d.tickets)}`);
  if (d.total != null) out.push(`на ${money(Number(d.total))}`);
  if (d.status) out.push(STATUSES[text(d.status)] ?? text(d.status));
  if (d.reason) out.push(`причина: ${text(d.reason)}`);
  return out.join(', ');
}

export function Journal() {
  const [size, setSize] = useState(100);
  const data = useLoad(async () => {
    // Newest first, `size` of them; the server gives at most 1000 per request.
    const rows: Entry[] = [];
    for (;;) {
      const before = rows.at(-1)?.id;
      let q = table('activity').select('id,at,actor_name,action,event_id,order_id,details').order('id', { ascending: false }).limit(Math.min(1000, size - rows.length));
      if (before != null) q = q.lt('id', before);
      const { data, error } = await q;
      if (error) throw new Error(error.message);
      rows.push(...(data as Entry[]));
      if (rows.length >= size || !data.length) break;
    }
    const orders = [...new Set(rows.map((r) => r.order_id).filter(Boolean))] as string[];
    const codes = new Map<string, string>();
    for (let i = 0; i < orders.length; i += 100) {
      const part = await allRows<{ id: string; code: string; name: string }>(() => table('orders').select('id,code,name').in('id', orders.slice(i, i + 100)).order('id'));
      for (const o of part) codes.set(o.id, `заказ ${o.code}, ${o.name}`);
    }
    const events = new Map((await adminEvents()).map((e) => [e.id, tr(e.title, 'ru')]));
    return { rows, codes, events, size };
  }, [size], true);
  if (!data.data) return <Loading state={data} />;
  const { rows, codes, events } = data.data;
  const busy = data.data.size !== size;
  return (
    <>
      <div class="ad-head"><h1>Журнал</h1><Act kind="quiet" run={data.reload} done="Обновлено">Обновить</Act></div>
      {data.error && <p class="ad-note ad-note-bad" role="alert">{data.error}</p>}
      {!rows.length && <p class="ad-note">Здесь будут заказы, оплаты, входы и изменения.</p>}
      <ul class="ad-log">
        {rows.map((r) => (
          <li key={r.id}>
            <time dateTime={r.at}>{dateTime(r.at, 'ru')}</time>
            <span>
              <strong>{ACTIONS[r.action] ?? r.action}</strong>
              {[details(r.details), r.order_id && codes.get(r.order_id), r.event_id && events.get(r.event_id)].filter(Boolean).map((x) => `, ${x}`)}
              {r.order_id && r.event_id && codes.has(r.order_id) && <> <a class="ad-link" href={`#/events/${r.event_id}/orders/${r.order_id}`}>открыть</a></>}
            </span>
            <span class="ad-muted">{r.actor_name || 'с сайта'}</span>
          </li>
        ))}
      </ul>
      {rows.length >= size && <button type="button" class="ad-btn" disabled={busy} onClick={() => setSize(size + 200)}>{busy ? 'Загрузка…' : 'Показать ещё'}</button>}
    </>
  );
}
