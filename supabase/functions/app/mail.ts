// Letters through Resend and the outbox worker.
import { encodeBase64 } from '@std/encoding/base64';
import { env, Fail, type Lang, log, money, type Order, pick, rpc, SITE, type Ticket, when } from './shared.ts';
import { ticketsPdf } from './pdf.ts';

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

interface Letter {
  subject: string;
  lang: Lang;
  title: string;
  intro: string;
  rows: [string, string][];
  links: [string, string][]; // label, url
  note?: string;
}

function html(l: Letter): string {
  const dir = l.lang === 'he' ? 'rtl' : 'ltr';
  const start = l.lang === 'he' ? 'right' : 'left';
  const rows = l.rows.map(([k, v]) =>
    `<tr><td style="padding:4px 0;color:#5f5c57;font-size:13px;vertical-align:top;text-align:${start};width:34%">${esc(k)}</td>` +
    `<td style="padding:4px 8px;font-size:15px;font-weight:bold;text-align:${start}"><bdi>${esc(v)}</bdi></td></tr>`).join('');
  const links = l.links.map(([k, url], i) =>
    `<p style="margin:14px 0"><a href="${esc(url)}" style="${i ? 'color:#000;text-decoration:underline' : 'display:inline-block;background:#ffe500;color:#000;padding:14px 22px;font-weight:bold;text-decoration:none'}">${esc(k)}</a></p>`).join('');
  return `<!doctype html><html lang="${l.lang}" dir="${dir}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>` +
    `<body style="margin:0;background:#000;padding:16px;font-family:Arial,Helvetica,sans-serif;color:#000">` +
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;margin:0 auto" dir="${dir}">` +
    `<tr><td style="color:#f3f1ea;font-size:18px;font-weight:bold;padding:4px 0 14px;text-align:${start}">2M MEDIA</td></tr>` +
    `<tr><td style="background:#f3f1ea;padding:22px;text-align:${start}">` +
    `<h1 style="margin:0 0 10px;font-size:22px">${esc(l.title)}</h1><p style="margin:0 0 14px;font-size:15px;line-height:1.5">${esc(l.intro)}</p>` +
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0">${rows}</table>` +
    (l.note ? `<p style="border:2px solid #000;padding:12px;font-size:14px;line-height:1.5;white-space:pre-line">${esc(l.note).replace(/\+?\d[\d-]{7,}\d/g, '<bdi dir="ltr" style="white-space:nowrap">$&</bdi>')}</p>` : '') +
    links + `</td></tr></table></body></html>`;
}
const plain = (l: Letter) =>
  [l.title, '', l.intro, '', ...l.rows.map(([k, v]) => (k ? `${k}: ${v}` : v)), ...(l.note ? ['', l.note] : []), '', ...l.links.map(([k, u]) => `${k}: ${u}`)].join('\n');

const T = {
  ru: {
    tickets: ['Ваши билеты', 'Заказ оформлен. Билеты приложены к письму: покажите QR-код на входе.'],
    paid: ['Оплата получена', 'Спасибо! Мы получили оплату. Обновлённые билеты приложены к письму.'],
    cancelled: ['Заказ отменён', 'Эти билеты отменены и больше не действуют.'],
    part: ['Часть билетов отменена', 'Отменённые билеты больше не действуют. Остальные в силе.'],
    order: 'Заказ', event: 'Мероприятие', when: 'Когда', where: 'Где', places: 'Билеты', due: 'К оплате', map: 'Открыть на карте', mine: 'Открыть мои билеты', row: 'ряд', table: 'стол', seat: 'место',
  },
  en: {
    tickets: ['Your tickets', 'Your order is made. The tickets are attached: show the QR code at the door.'],
    paid: ['Payment received', 'Thank you! We received your payment. The updated tickets are attached.'],
    cancelled: ['Order cancelled', 'These tickets are cancelled and no longer valid.'],
    part: ['Some tickets cancelled', 'The cancelled tickets are no longer valid. The others still are.'],
    order: 'Order', event: 'Event', when: 'When', where: 'Where', places: 'Tickets', due: 'To pay', map: 'Open the map', mine: 'Open my tickets', row: 'row', table: 'table', seat: 'seat',
  },
  he: {
    tickets: ['הכרטיסים שלכם', 'ההזמנה נקלטה. הכרטיסים מצורפים: הציגו את קוד ה-QR בכניסה.'],
    paid: ['התשלום התקבל', 'תודה! התשלום התקבל. הכרטיסים המעודכנים מצורפים.'],
    cancelled: ['ההזמנה בוטלה', 'הכרטיסים האלה בוטלו ואינם תקפים.'],
    part: ['חלק מהכרטיסים בוטלו', 'הכרטיסים שבוטלו אינם תקפים. השאר עדיין תקפים.'],
    order: 'הזמנה', event: 'אירוע', when: 'מתי', where: 'איפה', places: 'כרטיסים', due: 'לתשלום', map: 'פתיחה במפה', mine: 'לכרטיסים שלי', row: 'שורה', table: 'שולחן', seat: 'מקום',
  },
};

function placeOf(t: Ticket, lang: Lang): string {
  const w = T[lang];
  const at = t.place && t.seat ? `, ${t.place === 'table' ? w.table : w.row} ${t.row}, ${w.seat} ${t.seat}` : '';
  return `${pick(t.type_name, lang)}${at}`;
}

type Kind = 'tickets' | 'paid' | 'cancelled' | 'owner';
interface Job { id: number; kind: Kind; recipient: string; order_token: string; tries: number }

/** The letter for one job, or null when there is nothing left to say (tickets of a cancelled order). */
function letter(kind: Kind, o: Order): { letter: Letter; attach: Ticket[] } | null {
  const valid = o.status === 'active' ? o.tickets.filter((t) => t.status === 'valid') : [];
  if (kind === 'owner') {
    const d = when(o.event.starts_at, 'ru');
    const listed = valid.length ? valid : o.tickets;
    return {
      attach: [],
      letter: {
        lang: 'ru', subject: `Новый заказ ${o.code}: ${pick(o.event.title, 'ru')}`, title: 'Новый заказ',
        intro: o.status === 'cancelled' ? 'Заказ уже отменён.' : Number(o.due) > 0 ? 'Ещё не оплачен.' : Number(o.total) > 0 ? 'Оплачен.' : 'Бесплатный.',
        rows: [
          ['Кто', o.name], ['Телефон', o.phone ?? ''], ['Мероприятие', pick(o.event.title, 'ru')], ['Когда', `${d.date}, ${d.time}`],
          ['Места', listed.map((t) => placeOf(t, 'ru')).join('; ')], ['Сумма', money(o.total)], ['К оплате', money(o.due)], ['Заказ', o.code],
        ],
        links: [['Открыть админку', `${SITE}/admin/`]],
      },
    };
  }
  if (kind !== 'cancelled' && !valid.length) return null;
  const lang: Lang = T[o.lang] ? o.lang : 'he', w = T[lang], d = when(o.event.starts_at, lang);
  const part = kind === 'cancelled' && valid.length > 0;
  const [head, intro] = w[part ? 'part' : kind];
  const listed = kind === 'cancelled' ? o.tickets.filter((t) => t.status === 'cancelled') : valid;
  const due = kind === 'cancelled' ? 0 : Number(o.due);
  const links: [string, string][] = [];
  if (kind !== 'cancelled' || part) links.push([w.mine, `${SITE}/${lang}/tickets/#${o.token}`]);
  if (kind !== 'cancelled' && /^https?:\/\//.test(o.event.map_url ?? '')) links.push([w.map, o.event.map_url]);
  const title = pick(o.event.title, lang);
  return {
    attach: kind === 'cancelled' ? [] : valid,
    letter: {
      lang, subject: `${head}: ${title}`, title: head, intro,
      rows: [
        [w.order, o.code], [w.event, title], [w.when, `${d.date}, ${d.time}`],
        [w.where, [pick(o.event.place, lang), pick(o.event.address, lang)].filter(Boolean).join(', ')],
        [w.places, listed.map((t) => placeOf(t, lang)).join('; ')],
        ...(due > 0 ? [[w.due, money(due)] as [string, string]] : []),
      ],
      links,
      note: due > 0 ? pick(o.event.pay_note, lang) : undefined,
    },
  };
}

const resend = (body: unknown, headers: Record<string, string> = {}) =>
  fetch(`${env('RESEND_BASE') || 'https://api.resend.com'}/emails`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${env('RESEND_API_KEY')}`, 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  });

/** MAIL_REPLY_TO is a secret the owner sets: the repo is public, no private address is written here. */
const envelope = (to: string, l: Letter) => ({
  from: '2M Media <tickets@2mmedia.co>',
  ...(env('MAIL_REPLY_TO') ? { reply_to: env('MAIL_REPLY_TO') } : {}),
  to: [to], subject: l.subject, html: html(l), text: plain(l),
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let lastSend = 0;

/** Sends one job; returns how many PDFs it took. */
async function send(job: Job): Promise<number> {
  const order = await rpc<Order | null>('order_for_mail', { p_token: job.order_token });
  const made = order && job.recipient ? letter(job.kind, order) : null;
  if (!order || !made) {
    await rpc('jobs_off', { p_id: job.id });
    return 0;
  }
  const attachments = [];
  // A file per ticket, made one by one. A very big order gets one file, or it would not fit the CPU limit.
  const files = made.attach.length > 20 ? [made.attach] : made.attach.map((t) => [t]);
  for (const tickets of files) {
    const name = String(tickets.length === 1 ? tickets[0].short : order.code).replace(/[^\w-]/g, '');
    attachments.push({ filename: `2M-Media-${name}.pdf`, content: encodeBase64(await ticketsPdf(order, tickets)) });
  }
  await sleep(Math.max(0, lastSend + 550 - Date.now())); // Resend allows 2 a second
  lastSend = Date.now();
  const res = await resend(
    { ...envelope(job.recipient, made.letter), ...(attachments.length ? { attachments } : {}) },
    { 'Idempotency-Key': `outbox-${job.id}` },
  );
  const answer = await res.json().catch(() => null);
  // Same key with other content: the first attempt was already accepted, only our note of it got lost.
  if (!res.ok && !(res.status === 409 && answer?.name === 'invalid_idempotent_request')) {
    throw new Fail('resend', `${res.status} ${String(answer?.name ?? '').slice(0, 60)}`);
  }
  await rpc('jobs_done', { p_id: job.id, p_ok: true, p_error: null });
  return made.attach.length;
}

/** The new one-time link for an admin who forgot the password. */
export async function sendSetupLink(to: string, link: string): Promise<void> {
  const res = await resend(envelope(to, {
    lang: 'ru', subject: 'Новый пароль для админки 2M Media', title: 'Новый пароль',
    intro: 'Откройте ссылку, чтобы задать новый пароль. Она работает один раз. Если вы не просили об этом, просто удалите письмо.',
    rows: [], links: [['Задать пароль', link]],
  }));
  await res.body?.cancel();
  if (!res.ok) throw new Fail('resend', String(res.status));
}

/** Works through the outbox. What does not fit in the budget waits for the next ping. */
export async function mailJobs(): Promise<void> {
  const on = !!env('RESEND_API_KEY');
  const started = Date.now();
  let pdfs = 0;
  // Failures are reported at the end: a job handed back at once would be taken again and burn all its tries.
  const failed: [number, string][] = [];
  for (let done = 0; done < 20 && pdfs < 12 && Date.now() - started < 40_000;) {
    // One at a time when sending, so a job is never taken and then left behind.
    const jobs = await rpc<Job[] | null>('jobs_take', { p_limit: on ? 1 : 20 });
    if (!jobs?.length) break;
    for (const job of jobs) {
      done++;
      try {
        if (on) pdfs += await send(job);
        else await rpc('jobs_off', { p_id: job.id });
      } catch (e) {
        log('job', e);
        failed.push([job.id, e instanceof Fail ? e.message : e instanceof Error ? e.name : 'error']);
      }
    }
  }
  for (const [id, why] of failed) await rpc('jobs_done', { p_id: id, p_ok: false, p_error: why }).catch((x) => log('jobs_done', x));
}
