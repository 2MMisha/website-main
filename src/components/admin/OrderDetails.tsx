import { useState } from 'preact/hooks';
import { cancelTickets, pdfUrl, resendTickets, resetEntry, takePayment } from '../../lib/api';
import { AT_DOOR, PAY_METHODS, SITE, type Lang } from '../../lib/config';
import { dateTime, money, seatText, tr, waLink } from '../../lib/format';
import type { AdminEvent, PayMethod, StaffOrder, TicketView } from '../../lib/types';
import { PrintButton } from '../print/PrintButton';
import { METHODS, phoneText, sum } from './lib';
import { Act, Field, Modal, checked, confirmBox, toast, val } from './ui';

const MESSAGE: Record<Lang, (o: { name: string; title: string; date: string; link: string; due: string }) => string> = {
  ru: (o) => `Здравствуйте, ${o.name}! Ваши билеты на «${o.title}», ${o.date}:\n${o.link}${o.due && `\nК оплате: ${o.due}.`}`,
  en: (o) => `Hello ${o.name}! Your tickets for “${o.title}”, ${o.date}:\n${o.link}${o.due && `\nTo pay: ${o.due}.`}`,
  he: (o) => `שלום ${o.name}! הכרטיסים שלך ל"${o.title}", ${o.date}:\n${o.link}${o.due && `\nלתשלום: ${o.due}.`}`,
};

export function orderWhatsApp(o: StaffOrder, e: Pick<AdminEvent, 'title' | 'starts_at'>): string {
  return waLink(o.phone, MESSAGE[o.lang]({
    name: o.name, title: tr(e.title, o.lang), date: e.starts_at ? dateTime(e.starts_at, o.lang) : '',
    link: `${SITE}/${o.lang}/tickets/#${o.token}`, due: o.due > 0 && o.status === 'active' ? money(o.due) : '',
  }));
}

export const ticketPlace = (t: TicketView) => [tr(t.type_name, 'ru'), seatText(t, 'ru')].filter(Boolean).join(', ');

const PAY_ERR = { already_paid: 'Эти билеты уже оплачены. Список обновлён.', cancelled: 'Заказ или билет отменён.', not_found: 'Заказ не найден.' };
const CANCEL_ERR = { refund_method: 'Укажите, как вернули деньги.', not_found: 'Билеты не найдены: возможно, уже отменены.', entered: 'По одному из билетов уже вошли. Сначала сбросьте отметку входа.' };

export function OrderDetails({ order: o, event, reload, onClose }: { order: StaffOrder; event: AdminEvent; reload: () => Promise<void>; onClose: () => void }) {
  const valid = o.tickets.filter((t) => t.status === 'valid');
  const unpaid = valid.filter((t) => !t.paid);
  const [method, setMethod] = useState<PayMethod>(o.pay_by ?? 'cash');
  const [cancelling, setCancelling] = useState(false);

  const pay = async (tickets: TicketView[] | null) => {
    const list = tickets ?? unpaid;
    const amount = sum(list, (t) => t.amount);
    const what = tickets ? `билет ${tickets.map((t) => t.short).join(', ')}` : `все неоплаченные билеты (${list.length})`;
    if (!(await confirmBox({ title: `Принять ${money(amount)}?`, text: `${o.name}, заказ ${o.code}: ${what}.\nСпособ: ${METHODS[method]}.`, ok: `Принял ${money(amount)}` }))) return false;
    const r = await takePayment(o.id, tickets ? tickets.map((t) => t.id) : null, method);
    await reload();
    if (!r.ok) throw new Error(PAY_ERR[r.error] ?? r.error);
    toast(`Оплата отмечена: ${money(r.amount)}, ${METHODS[method].toLowerCase()}`);
  };

  return (
    <Modal title={`Заказ ${o.code}`} onClose={onClose} wide>
      <div class="ad-order-top">
        <p><strong>{o.name}</strong>{o.status === 'cancelled' && <span class="ad-tag ad-tag-cancelled">Отменён</span>}</p>
        <p><a class="ad-link" href={`tel:+${o.phone}`}>{phoneText(o.phone)}</a>{o.email ? <>, <a class="ad-link" href={`mailto:${o.email}`}>{o.email}</a></> : ', без email'}</p>
        <p class="ad-muted">
          {dateTime(o.created_at, 'ru')}, {o.source === 'staff' ? `продажа в кассе${o.created_by_name ? ` (${o.created_by_name})` : ''}` : 'заказ с сайта'}
          {o.doc_last4 ? `, документ …${o.doc_last4}` : ''}
        </p>
        <p>Сумма {money(o.total)}{o.discount > 0 ? ` (скидка ${money(o.discount)}${o.promo_code ? `, ${o.promo_code}` : ''}${o.sale_name ? `, ${tr(o.sale_name, 'ru') || 'распродажа'}` : ''})` : ''}.{' '}
          {o.status === 'active' && (o.due > 0 ? <b class="ad-due">К оплате {money(o.due)}</b> : <b class="ad-ok">Оплачен</b>)}</p>
        {o.status === 'active' && o.due > 0 && o.pay_by && <p>Хочет платить: <b>{METHODS[o.pay_by].toLowerCase()}</b>. {AT_DOOR.includes(o.pay_by) ? 'Заплатит на входе.' : <b class="ad-due">Свяжитесь с покупателем для оплаты.</b>}</p>}
        {o.cancel_reason && <p class="ad-muted">Причина отмены: {o.cancel_reason}</p>}
      </div>

      {o.status === 'active' && unpaid.length > 0 && (
        <div class="ad-pay">
          <Field label="Способ оплаты">
            <select value={method} onChange={(e) => setMethod(val(e) as PayMethod)}>
              {PAY_METHODS.map((k) => <option key={k} value={k}>{METHODS[k]}</option>)}
            </select>
          </Field>
          <Act kind="main" run={() => pay(null)}>Отметить оплату всех: {money(o.due)}</Act>
        </div>
      )}

      <ul class="ad-rows">
        {o.tickets.map((t) => (
          <li key={t.id} class={t.status === 'cancelled' ? 'ad-off' : ''}>
            <div class="ad-rows-main">
              <strong>{ticketPlace(t)}</strong>
              <span class="ad-muted">
                {t.short}, {money(t.amount)}{t.at_door && ' (цена на месте)'},{' '}
                {t.status === 'cancelled' ? 'отменён' : <>
                  {t.paid ? 'оплачен' : <b class="ad-due">не оплачен</b>}
                  {t.entered_at ? `, вошёл ${dateTime(t.entered_at, 'ru')}` : ', не входил'}
                </>}
              </span>
            </div>
            {t.status === 'valid' && (
              <div class="ad-actions">
                {!t.paid && unpaid.length > 1 && <Act run={() => pay([t])}>Оплата {money(t.amount)}</Act>}
                <a class="ad-btn" href={pdfUrl(o.token, t.id)} target="_blank" rel="noopener noreferrer">PDF</a>
                {valid.length > 1 && <PrintButton token={o.token} ticket={t.id} lang="ru" cls="ad-btn" btn="ad-btn" label="Печать" />}
                {t.entered_at && <Act done="Отметка входа снята" run={async () => {
                  if (!(await confirmBox({ title: 'Сбросить отметку входа?', text: `Билет ${t.short} снова сможет пройти один раз. Делайте это, только если отсканировали по ошибке.`, ok: 'Сбросить' }))) return false;
                  await resetEntry(t.id);
                  await reload();
                }}>Сбросить вход</Act>}
              </div>
            )}
          </li>
        ))}
      </ul>

      <div class="ad-actions">
        {valid.length > 0 && <>
          <PrintButton token={o.token} count={valid.length} lang="ru" cls="ad-btn ad-btn-main" btn="ad-btn" />
          <a class="ad-btn" href={orderWhatsApp(o, event)} target="_blank" rel="noopener noreferrer">Отправить в WhatsApp</a>
          <Act disabled={!o.email} title={o.email ? '' : 'В заказе нет email'} done="Письмо поставлено в отправку" run={async () => {
            const r = await resendTickets(o.id);
            if (!r.ok) throw new Error(r.error === 'no_email' ? 'В заказе нет email.' : r.error === 'mail_off' ? 'Почта ещё не настроена: письма не отправляются.' : r.error);
          }}>Отправить письмом ещё раз</Act>
          <a class="ad-btn" href={pdfUrl(o.token)} target="_blank" rel="noopener noreferrer">Все билеты в PDF</a>
          {!cancelling && <button type="button" class="ad-btn ad-btn-danger" onClick={() => setCancelling(true)}>Отменить билеты</button>}
        </>}
      </div>
      {cancelling && valid.length > 0 && <Cancel order={o} reload={reload} done={() => setCancelling(false)} />}
    </Modal>
  );
}

function Cancel({ order: o, reload, done }: { order: StaffOrder; reload: () => Promise<void>; done: () => void }) {
  const valid = o.tickets.filter((t) => t.status === 'valid');
  const [picked, setPicked] = useState<string[]>(valid.length === 1 ? [valid[0].id] : []);
  const [refund, setRefund] = useState<PayMethod | ''>('');
  const [reason, setReason] = useState('');
  const chosen = valid.filter((t) => picked.includes(t.id));
  const back = sum(chosen.filter((t) => t.paid), (t) => t.amount);
  return (
    <fieldset class="ad-cancel">
      <legend>Отмена билетов</legend>
      {valid.map((t) => (
        <label class="ad-check" key={t.id}>
          <input type="checkbox" checked={picked.includes(t.id)} onChange={(e) => setPicked(checked(e) ? [...picked, t.id] : picked.filter((x) => x !== t.id))} />
          {ticketPlace(t)}, {t.short}, {money(t.amount)}{t.paid ? ', оплачен' : ''}
        </label>
      ))}
      <div class="ad-grid">
        {back > 0 && (
          <Field label={`Как вернули ${money(back)}`}>
            <select value={refund} onChange={(e) => setRefund(val(e) as PayMethod)}>
              <option value="">Выберите</option>
              {PAY_METHODS.map((k) => <option key={k} value={k}>{METHODS[k]}</option>)}
            </select>
          </Field>
        )}
        <Field label="Причина"><input value={reason} onInput={(e) => setReason(val(e))} /></Field>
      </div>
      <div class="ad-actions">
        <Act kind="danger" disabled={!chosen.length} run={async () => {
          if (back > 0 && !refund) throw new Error(CANCEL_ERR.refund_method);
          if (!(await confirmBox({
            title: back > 0 ? `Отменить и вернуть ${money(back)}?` : `Отменить билеты: ${chosen.length}?`,
            text: `QR перестанут работать, места снова поступят в продажу.${back > 0 && refund ? `\nВозврат ${money(back)}, способ: ${METHODS[refund]}.` : ''}`,
            ok: back > 0 ? `Вернул ${money(back)}, отменить` : 'Отменить билеты', danger: true,
          }))) return false;
          const r = await cancelTickets(o.id, chosen.length === valid.length ? null : chosen.map((t) => t.id), back > 0 ? (refund as PayMethod) : null, reason.trim());
          await reload();
          if (!r.ok) throw new Error(CANCEL_ERR[r.error] ?? r.error);
          toast(r.refunded > 0 ? `Отменено, возврат ${money(r.refunded)}` : 'Билеты отменены');
          done();
        }}>Отменить выбранные</Act>
        <button type="button" class="ad-btn" onClick={done}>Не отменять</button>
      </div>
    </fieldset>
  );
}
