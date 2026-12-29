// Settings, and the journal of who did what.
import { useEffect, useState } from 'preact/hooks';
import { dateTime, money, tr } from '../../lib/format';
import { adminEvents, checkMail, db, pushNow, retryMails } from '../../lib/api';
import type { L10n } from '../../lib/types';
import type { Lang } from '../../lib/config';
import { L10nFields } from './L10nFields';
import { PrintButton } from '../print/PrintButton';
import { SAMPLE } from '../print/sample';
import { METHODS, allRows, errText, run, table } from './lib';
import { pushBarrier, pushBlocked, pushOff, pushOn, pushSdk } from './push';
import { Act, Field, Loading, toast, useGuard, useLoad, val } from './ui';

interface Row { pay_note: L10n; mail_ready: boolean; rebuild_ready: boolean }
interface Push { appId: string; ready: boolean; last: Sent | null }
interface Sent { status: 'new' | 'sending' | 'sent' | 'failed' | 'off'; error: string | null; created_at: string }

/** The site is published before the database change is pasted: then there is nothing of push yet. */
async function loadPush(): Promise<Push | null> {
  const [s, out] = await Promise.all([
    table('settings').select('push_app_id,push_ready').eq('id', 1).single(),
    table('push_outbox').select('status,error,created_at').order('id', { ascending: false }).limit(20),
  ]);
  const error = s.error ?? out.error;
  if (error) {
    if (/42703|42P01|PGRST20[45]/.test(error.code ?? '') || /does not exist|schema cache/.test(error.message)) return null;
    throw new Error(error.message);
  }
  const row = s.data as { push_app_id: string; push_ready: boolean };
  // The newest one that was sent or has something to say.
  const last = (out.data as Sent[]).find((m) => m.status === 'sent' || m.error) ?? null;
  return { appId: row.push_app_id ?? '', ready: row.push_ready, last };
}

export function Settings() {
  const data = useLoad(async () => {
    const [s, mails, push] = await Promise.all([
      table('settings').select('pay_note,mail_ready,rebuild_ready').eq('id', 1).single(),
      table('mail_outbox').select('id,kind,recipient,status,error,created_at,sent_at').order('id', { ascending: false }).limit(200),
      loadPush(),
    ]);
    if (s.error) throw new Error(s.error.message);
    if (mails.error) throw new Error(mails.error.message);
    return { row: s.data as Row, mails: mails.data as Mail[], push };
  }, []);
  if (!data.data) return <Loading state={data} />;
  return <SettingsForm {...data.data} reload={data.reload} />;
}

interface Mail { id: number; kind: string; recipient: string; status: 'new' | 'sending' | 'sent' | 'failed' | 'off'; error: string | null; created_at: string; sent_at: string | null }

/** What the mail service answered, in words the owner can act on. */
function mailTrouble(ready: boolean, mails: Mail[]): string {
  if (!ready) return 'Ключ Resend не подключён. Supabase → Edge Functions → Secrets: добавьте секрет с именем RESEND_API_KEY. Если он уже есть, нажмите «Проверить почту ещё раз». Не помогло: проверьте имя секрета, оно должно совпадать буква в букву, без пробелов.';
  const last = mails[0]?.status === 'sent' ? null : mails.find((m) => m.error)?.error;
  if (!last) return '';
  if (/validation_error/.test(last)) return 'Resend не отправляет с адреса @2mmedia.co: домен не подтверждён. Resend → Domains → 2mmedia.co: добавьте показанные там записи в DNS домена и дождитесь слова Verified.';
  if (/api_key|resend 40[13]/.test(last)) return 'Resend не принимает ключ. Создайте новый: Resend → API Keys, и замените RESEND_API_KEY в Supabase → Edge Functions → Secrets.';
  if (/429|quota|rate_limit/.test(last)) return 'Закончился лимит писем в Resend. Попробуйте позже или увеличьте тариф.';
  return `Письмо не ушло. Ответ почтового сервиса: ${last}`;
}
const MAIL_KIND: Record<string, string> = { tickets: 'билеты', paid: 'оплата принята', cancelled: 'отмена', owner: 'вам о заказе', summary: 'итоги дня' };
const MAIL_STATUS: Record<Mail['status'], string> = { new: 'в очереди', sending: 'отправляется', sent: 'отправлено', failed: 'не ушло', off: 'не отправлялось' };

function SettingsForm({ row, mails, push, reload }: { row: Row; mails: Mail[]; push: Push | null; reload: () => void }) {
  const trouble = mailTrouble(row.mail_ready, mails);
  const unsent = mails.filter((m) => (m.status === 'failed' || m.status === 'off') && (m.kind === 'tickets' || m.kind === 'paid')).length;
  const [note, setNote] = useState<L10n>(row.pay_note ?? {});
  const [saved, setSaved] = useState(() => JSON.stringify(row.pay_note ?? {}));
  const [lang, setLang] = useState<Lang>('ru');
  const dirty = JSON.stringify(note) !== saved;
  const [appDirty, setAppDirty] = useState(false);
  useGuard(dirty || appDirty);
  return (
    <>
      <div class="ad-head"><h1>Настройки</h1></div>
      <section class="ad-card">
        <h2>Как оплатить (общий текст для всех мероприятий)</h2>
        <L10nFields lang={lang} onLang={setLang} onChange={(_, v) => setNote(v)} fields={[{ key: 'note', label: 'Как оплатить', value: note, rows: 4 }]} />
        <div class="ad-actions">
          <Act kind="main" done="Настройки сохранены" disabled={!dirty} run={async () => {
            await run(table('settings').update({ pay_note: note }).eq('id', 1));
            setSaved(JSON.stringify(note));
          }}>Сохранить</Act>
        </div>
      </section>
      <NotifyCard push={push} reload={reload} onDirty={setAppDirty} />
      <section class="ad-card">
        <h2>Принтер билетов 58 мм</h2>
        <p>Напечатайте пробный билет, чтобы проверить принтер. Заказ при этом не создаётся, по пробному билету войти нельзя.</p>
        <div class="ad-actions"><PrintButton token={SAMPLE} lang="ru" cls="ad-btn ad-btn-main" btn="ad-btn" label="Пробная печать" /></div>
      </section>
      <section class="ad-card">
        <h2>Что работает</h2>
        <p class={trouble ? 'ad-state' : 'ad-state ad-state-on'}>
          <b>Письма с билетами.</b> {trouble || 'Почта настроена: билеты уходят покупателям на email.'}
          {trouble && ' Пока отправляйте билеты в WhatsApp из заказа.'}
        </p>
        <div class="ad-actions">
          <Act run={async () => { await checkMail(); reload(); }} done="Проверено">Проверить почту ещё раз</Act>
          {unsent > 0 && <Act disabled={!row.mail_ready} title={row.mail_ready ? '' : 'Сначала подключите ключ Resend'} run={async () => {
            const n = await retryMails();
            toast(n ? `Снова в отправке: ${n}. Обновите через минуту.` : 'Нечего отправлять: эти мероприятия уже прошли или заказы отменены.');
            reload();
          }}>Отправить неотправленные ({unsent})</Act>}
        </div>
        {mails.length > 0 && (
          <details class="ad-mails">
            <summary>Последние письма</summary>
            <ul class="ad-log">
              {mails.slice(0, 15).map((m) => (
                <li key={m.id}>
                  <time dateTime={m.created_at}>{dateTime(m.created_at, 'ru')}</time>
                  <span><strong>{MAIL_STATUS[m.status]}</strong>, {MAIL_KIND[m.kind] ?? m.kind}{m.error && m.status !== 'sent' ? `, ответ: ${m.error}` : ''}</span>
                  <span class="ad-muted">{m.recipient}</span>
                </li>
              ))}
            </ul>
          </details>
        )}
        <p class={row.rebuild_ready ? 'ad-state ad-state-on' : 'ad-state'}>
          <b>Обновление сайта.</b> {row.rebuild_ready ? 'Сайт пересобирается сам после изменений в мероприятиях, это занимает несколько минут.' : 'Быстрое обновление ещё не настроено. Новое мероприятие открывается сразу, но превью ссылки в WhatsApp появится в течение часа или двух.'}
        </p>
      </section>
    </>
  );
}

// ---------- Push notifications ----------
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function pushTrouble(last: Sent | null): string {
  const e = last && last.status !== 'sent' ? last.error : null;
  if (!e) return '';
  if (e === 'no_subscribers') return 'Ни на одном устройстве уведомления не включены.';
  if (/^onesignal 40[13]/.test(e)) return 'OneSignal не принимает ключ. Возьмите новый в OneSignal → Settings → Keys & IDs и замените ONESIGNAL_API_KEY в Supabase → Edge Functions → Secrets.';
  return `Ответ сервиса: ${e}`;
}

function NotifyCard({ push, reload, onDirty }: { push: Push | null; reload: () => void; onDirty: (on: boolean) => void }) {
  return (
    <section class="ad-card">
      <h2>Уведомления</h2>
      <p>Каждый день в 23:00, если впереди есть мероприятия: сколько билетов продано за день и всего.</p>
      {push ? <NotifySetup push={push} reload={reload} onDirty={onDirty} /> : <p class="ad-state">Сначала вставьте в Supabase файл с уведомлениями.</p>}
    </section>
  );
}

function NotifySetup({ push, reload, onDirty }: { push: Push; reload: () => void; onDirty: (on: boolean) => void }) {
  const [appId, setAppId] = useState(push.appId);
  const [error, setError] = useState('');
  const dirty = appId.trim().toLowerCase() !== push.appId;
  useEffect(() => { onDirty(dirty); }, [dirty]);
  const trouble = pushTrouble(push.last);
  return (
    <>
      <Field label="OneSignal App ID" error={error} hint="OneSignal → Settings → Keys & IDs.">
        <input value={appId} autocomplete="off" autocapitalize="off" spellcheck={false} onInput={(e) => { setAppId(val(e)); setError(''); }} />
      </Field>
      <div class="ad-actions">
        <Act done="App ID сохранён" disabled={!dirty} run={async () => {
          const id = appId.trim().toLowerCase();
          if (id && !UUID.test(id)) { setError('Проверьте App ID: он выглядит как 1234abcd-12ab-34cd-56ef-1234567890ab.'); return false; }
          await run(table('settings').update({ push_app_id: id }).eq('id', 1));
          setAppId(id);
          await reload();
        }}>Сохранить App ID</Act>
      </div>
      {!push.appId && <p class="ad-state">Уведомления ещё не настроены: вставьте App ID из OneSignal и сохраните.</p>}
      {!push.ready && (
        <>
          <p class="ad-state">Ключ OneSignal не подключён. Supabase → Edge Functions → Secrets: добавьте секрет с именем ONESIGNAL_API_KEY.</p>
          <div class="ad-actions"><Act done="Проверено" run={async () => { await checkMail(); await reload(); }}>Проверить ещё раз</Act></div>
        </>
      )}
      {push.appId && <Device key={push.appId} appId={push.appId} />}
      {trouble && <p class="ad-state">Последнее уведомление не ушло. {trouble}</p>}
      <div class="ad-actions">
        <Act disabled={!push.appId || !push.ready} title={push.appId && push.ready ? '' : 'Сначала сохраните App ID и подключите ключ'} run={async () => {
          const r = await pushNow();
          toast(r.ok ? 'Уведомление отправляется. Оно придёт в течение минуты.' : 'Сначала сохраните App ID.', !r.ok);
          if (r.ok) setTimeout(reload, 6000);
        }}>Прислать итоги сейчас</Act>
      </div>
    </>
  );
}

/** This browser: whether notifications come here, and the button to turn them on or off. */
function Device({ appId }: { appId: string }) {
  const barrier = pushBarrier();
  const [on, setOn] = useState<boolean>(); // unknown while OneSignal loads
  const [error, setError] = useState('');
  const [userId, setUserId] = useState('');
  const [blocked, setBlocked] = useState(pushBlocked);
  const [turn, setTurn] = useState(0);
  useEffect(() => {
    if (barrier) return;
    let gone = false;
    let stop = () => {};
    setError('');
    (async () => {
      const [one, session] = await Promise.all([pushSdk(appId), db().auth.getSession()]);
      if (gone) return;
      const sub = one.User.PushSubscription;
      const read = () => { setOn(!!sub.optedIn && !pushBlocked()); setBlocked(pushBlocked()); };
      setUserId(session.data.session?.user.id ?? '');
      read();
      sub.addEventListener('change', read);
      stop = () => sub.removeEventListener('change', read);
    })().catch((e) => { if (!gone) setError(errText(e)); });
    return () => { gone = true; stop(); };
  }, [turn]);

  if (barrier === 'ios') return <p class="ad-state">На iPhone: Поделиться → На экран «Домой», затем откройте админку оттуда и включите уведомления.</p>;
  if (barrier === 'unsupported') return <p class="ad-state">Этот браузер не умеет показывать уведомления. Откройте админку в Chrome, Safari, Edge или Firefox на своём устройстве.</p>;
  if (error) {
    return (
      <>
        <p class="ad-state" role="alert">{error}</p>
        <div class="ad-actions"><button type="button" class="ad-btn" onClick={() => setTurn(turn + 1)}>Повторить</button></div>
      </>
    );
  }
  if (blocked) return <p class="ad-state">Уведомления запрещены в браузере. Откройте настройки этого сайта (значок слева от адреса), разрешите уведомления и обновите страницу.</p>;
  if (on === undefined) return <p class="ad-muted"><span class="ad-spin" aria-hidden="true" /> Проверяем это устройство…</p>;
  return (
    <>
      <p class={on ? 'ad-state ad-state-on' : 'ad-state'}>{on ? 'На этом устройстве уведомления включены.' : 'На этом устройстве уведомления выключены.'}</p>
      <div class="ad-actions">
        {on ? (
          <Act key="off" done="Уведомления выключены" run={async () => { await pushOff(appId); setOn(false); }}>Выключить на этом устройстве</Act>
        ) : (
          <Act key="on" kind="main" run={async () => {
            const allowed = await pushOn(appId, userId);
            setBlocked(pushBlocked());
            if (!allowed) { toast('Браузер не разрешил уведомления.', true); return; }
            setOn(true);
            toast('Уведомления включены');
          }}>Включить на этом устройстве</Act>
        )}
      </div>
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
