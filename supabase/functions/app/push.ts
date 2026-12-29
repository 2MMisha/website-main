// The results of the day as a push notification to the admins, through OneSignal.
import { env, type L10n, log, money, pick, rpc, SITE } from './shared.ts';

interface Summary {
  from: string; to: string; cancelled: number; waiting: number; // waiting: how many buyers to contact for payment
  events: { title: L10n; starts_at: string; tickets: number; amount: number; total: number }[]; // all upcoming; sold between from and to, total so far
  money: { method: string; amount: number }[]; // received less given back
}
interface Job { id: number; key: string; app_id: string; tries: number; to: string[]; summary: Summary }

const METHOD: Record<string, string> = { cash: 'наличные', cheque: 'чек', bit: 'Bit', transfer: 'перевод', card: 'карта' };
/** The Russian form of a word for n things. */
const form = (n: number, one: string, few: string, many: string) =>
  n % 10 === 1 && n % 100 !== 11 ? one : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? few : many;
const tickets = (n: number) => `${n} ${form(n, 'билет', 'билета', 'билетов')}`;

/** A long title is cut after a whole word, so the numbers stay in sight. */
function short(title: string): string {
  if (title.length <= 40) return title;
  const head = title.slice(0, 41);
  const cut = head.lastIndexOf(' ');
  return `${head.slice(0, cut > 0 ? cut : 40).replace(/[\s.,:;\u2013\u2014-]+$/, '')}…`;
}

function text(s: Summary): { title: string; body: string } {
  const day = new Intl.DateTimeFormat('ru-RU', { timeZone: 'Asia/Jerusalem', day: 'numeric', month: 'long' }).format(new Date(s.to));
  const sold = s.events.reduce((a, e) => a + e.tickets, 0);
  // The ones with sales today go first; the rest keep their order.
  const events = [...s.events].sort((a, b) => Number(b.tickets > 0) - Number(a.tickets > 0));
  const lines = events.slice(0, 4).map((e) =>
    `${short(pick(e.title, 'ru'))}: ${e.tickets ? `+${e.tickets} на ${money(e.amount)}, ` : ''}всего ${e.total}`);
  const more = events.length - 4;
  if (more > 0) lines.push(`И ещё ${more} ${form(more, 'мероприятие', 'мероприятия', 'мероприятий')}`);

  const last: string[] = [];
  const paid = s.money.filter((m) => Number(m.amount));
  if (paid.length) {
    const sum = Math.round(paid.reduce((a, m) => a + Number(m.amount), 0) * 100) / 100;
    const sign = sum < 0 ? -1 : 1; // more given back than received
    const parts = paid.map((m) => `${METHOD[m.method] ?? m.method} ${money(sign * m.amount)}`).join(', ');
    last.push(`${sum < 0 ? 'Возвращено' : 'Получено'} ${money(sign * sum)} (${parts}).`);
  }
  if (s.cancelled) last.push(`${form(s.cancelled, 'Отменён', 'Отменено', 'Отменено')} ${tickets(s.cancelled)}.`);
  if (s.waiting) last.push(`Связаться для оплаты: ${s.waiting}.`);
  if (last.length) lines.push(last.join(' '));

  return {
    title: `Итоги дня, ${day}: ${sold ? `${form(sold, 'продан', 'продано', 'продано')} ${tickets(sold)}` : 'продаж не было'}`,
    body: lines.join('\n') || 'Предстоящих мероприятий нет.', // OneSignal takes no empty text
  };
}

/** Sends one job: null when it reached someone, otherwise a short code (never the answer itself). */
async function send(job: Job): Promise<string | null> {
  if (!job.to?.length) return 'no_subscribers';
  const { title, body } = text(job.summary);
  // The same Russian text twice: OneSignal requires `en`.
  const headings = { en: title, ru: title }, contents = { en: body, ru: body };
  let res: Response;
  try {
    res = await fetch(`${env('ONESIGNAL_BASE') || 'https://api.onesignal.com'}/notifications`, {
      method: 'POST',
      headers: { Authorization: `Key ${env('ONESIGNAL_API_KEY')}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        app_id: job.app_id, target_channel: 'push', include_aliases: { external_id: job.to }, idempotency_key: job.key,
        headings, contents, url: `${SITE}/admin/`,
      }),
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    return 'onesignal unreachable';
  }
  const answer = await res.json().catch(() => null);
  if (!res.ok) return `onesignal ${res.status}`;
  if (!answer) return 'onesignal answer';
  // 200 can still mean nobody got it. With an id, a few unknown admins among several are no failure.
  const unknown = answer.errors?.invalid_aliases?.external_id?.length;
  const partly = unknown < job.to.length && Object.keys(answer.errors).length === 1;
  const clean = !Object.keys(answer.errors ?? {}).length; // errors: a list or an object
  return answer.id && (clean || partly) ? null : 'no_subscribers';
}

/** Sends the waiting summaries; without the key they are switched off. */
export async function pushJobs(): Promise<void> {
  const on = !!env('ONESIGNAL_API_KEY');
  // Failures are reported at the end: a job handed back at once could be taken again and burn all its tries.
  const failed: [number, string][] = [];
  for (const job of (await rpc<Job[] | null>('push_take', { p_limit: 5 })) ?? []) {
    try {
      if (!on) {
        await rpc('push_off', { p_id: job.id });
        continue;
      }
      const why = await send(job);
      if (why) failed.push([job.id, why]);
      else await rpc('push_done', { p_id: job.id, p_ok: true, p_error: null });
    } catch (e) {
      log('push', e);
      failed.push([job.id, e instanceof Error ? e.name : 'error']);
    }
  }
  for (const [id, why] of failed) {
    console.error('push', why);
    await rpc('push_done', { p_id: id, p_ok: false, p_error: why }).catch((x) => log('push_done', x));
  }
}
