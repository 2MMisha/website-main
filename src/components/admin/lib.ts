// Helpers of the admin panel: paging, Jerusalem time, slugs, posters, wording.
import { db } from '../../lib/api';
import { TZ, type Lang } from '../../lib/config';
import type * as T from '../../lib/types';

export const LANG_NAMES: Record<Lang, string> = { ru: 'RU', en: 'EN', he: 'HE' };
export const LANG_ORDER: Lang[] = ['ru', 'en', 'he'];
export const LANG_WORD: Record<Lang, string> = { ru: 'русский', en: 'английский', he: 'иврит' };
// 'card' is not offered any more, the word stays for payments already in the journal.
export const METHODS: Record<T.PayMethod | 'card', string> = { cash: 'Наличные', cheque: 'Чек', bit: 'Bit', transfer: 'Перевод', card: 'Карта' };
export const ROLES: Record<T.Role, string> = { admin: 'Администратор', cashier: 'Кассир', controller: 'Контролёр' };

export const errText = (e: unknown) => {
  const m = e instanceof Error ? e.message : String((e as { message?: string })?.message ?? e);
  if (/failed to fetch|networkerror|load failed/i.test(m)) return 'Нет связи с сервером. Проверьте интернет и повторите.';
  if (/jwt|not authorized|permission denied|row-level security/i.test(m)) return 'Нет прав на это действие или вход устарел. Войдите заново.';
  return m;
};

/** Reads every row: the server returns at most 1000 at a time. `q` must be ordered. */
export async function allRows<R>(q: () => { range(a: number, b: number): PromiseLike<{ data: unknown; error: { message: string } | null }> }): Promise<R[]> {
  const out: R[] = [];
  for (;;) {
    const { data, error } = await q().range(out.length, out.length + 999);
    if (error) throw new Error(error.message);
    const rows = (data ?? []) as R[];
    out.push(...rows);
    // A short page may also mean the server's own cap is lower, so only an empty one ends it.
    if (!rows.length) return out;
  }
}
/** One write; throws the database's message. */
export async function run(q: PromiseLike<{ error: { message: string } | null }>): Promise<void> {
  const { error } = await q;
  if (error) throw new Error(error.message);
}
export const table = (name: string) => db().from(name);

// ---------- Time: everything is typed and shown as Asia/Jerusalem ----------
const parts = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
export function toWall(iso: string | null | undefined): { date: string; time: string } {
  if (!iso) return { date: '', time: '' };
  const p = Object.fromEntries(parts.formatToParts(new Date(iso)).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}
const offset = (ms: number) => {
  const w = toWall(new Date(ms).toISOString());
  return Date.parse(`${w.date}T${w.time}:00Z`) - Math.floor(ms / 60000) * 60000;
};
export function fromWall(date: string, time: string): string | null {
  if (!/^\d{4}-\d\d-\d\d$/.test(date) || !/^\d\d:\d\d/.test(time)) return null;
  const wall = Date.parse(`${date}T${time.slice(0, 5)}:00Z`);
  if (Number.isNaN(wall)) return null;
  // The offset before the change first: a repeated autumn hour means its first pass.
  const a = wall - offset(wall - 86400000 / 4);
  const same = (ms: number) => ms + offset(ms) === wall;
  const b = wall - offset(a);
  return new Date(same(a) ? a : same(b) ? b : Math.max(a, b)).toISOString();
}
export const nextDay = (date: string) => new Date(Date.parse(`${date}T12:00:00Z`) + 86400000).toISOString().slice(0, 10);
export const shortDate = (iso: string | null) => {
  if (!iso) return 'без даты';
  const { date, time } = toWall(iso);
  return `${date.slice(8)}.${date.slice(5, 7)}.${date.slice(0, 4)}, ${time}`;
};

// ---------- Address name (slug) ----------
const TRANSLIT: Record<string, string> = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'yo', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'kh', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya',
  א: 'a', ב: 'b', ג: 'g', ד: 'd', ה: 'h', ו: 'v', ז: 'z', ח: 'kh', ט: 't', י: 'y', כ: 'k', ך: 'k', ל: 'l', מ: 'm', ם: 'm', נ: 'n', ן: 'n', ס: 's', ע: 'a', פ: 'p', ף: 'f', צ: 'ts', ץ: 'ts', ק: 'k', ר: 'r', ש: 'sh', ת: 't',
};
export function slugify(s: string): string {
  // Inside a Hebrew word vav and yod are mostly vowels.
  const t = s.toLowerCase().replace(/וו/g, 'v').replace(/(?<=[\u05d0-\u05ea])ו/g, 'o').replace(/(?<=[\u05d0-\u05ea])י/g, 'i');
  return [...t].map((c) => TRANSLIT[c] ?? c).join('')
    .normalize('NFKD').replace(/[\u0300-\u036f\u0591-\u05c7'’"׳״]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 70).replace(/-+$/, '');
}
const SEED = Math.random().toString(36).slice(2, 7);
export function autoSlug(title: T.L10n, date: string): string {
  let s = slugify(title.en || title.ru || title.he || '');
  if (s.length < 3) s = `event-${s ? `${s}-` : ''}${date || SEED}`;
  return s.startsWith('etude-') ? `2m-${s}` : s;
}
export const SLUG_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;

// ---------- Posters ----------
async function jpeg(img: ImageBitmap, max: number): Promise<Blob> {
  const k = Math.min(1, max / Math.max(img.width, img.height));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(img.width * k));
  c.height = Math.max(1, Math.round(img.height * k));
  const g = c.getContext('2d')!;
  g.fillStyle = '#ffffff';
  g.fillRect(0, 0, c.width, c.height);
  g.imageSmoothingQuality = 'high';
  g.drawImage(img, 0, 0, c.width, c.height);
  return new Promise((ok, no) => c.toBlob((b) => (b ? ok(b) : no(new Error('Не получилось обработать картинку'))), 'image/jpeg', 0.86));
}
export async function uploadPoster(file: File, folder: string): Promise<{ poster: string; poster_small: string }> {
  let img: ImageBitmap;
  try {
    img = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    throw new Error('Этот файл не открывается как картинка. Подойдут JPG, PNG или WebP.');
  }
  const put = async (max: number) => {
    const path = `${folder}/${crypto.randomUUID()}.jpg`;
    const bucket = db().storage.from('posters');
    const { error } = await bucket.upload(path, await jpeg(img, max), { contentType: 'image/jpeg', cacheControl: '31536000' });
    if (error) throw new Error(error.message);
    return bucket.getPublicUrl(path).data.publicUrl;
  };
  const out = { poster: await put(1600), poster_small: await put(640) };
  img.close();
  return out;
}

export const sum = <A>(list: A[], f: (a: A) => number) => Math.round(list.reduce((s, a) => s + f(a), 0) * 100) / 100;
export const num = (s: string): number | null => {
  const v = Number(s.trim().replace(',', '.'));
  return s.trim() === '' || !Number.isFinite(v) ? null : v;
};
export const copy = (text: string) => navigator.clipboard.writeText(text);
export const uid = () => Math.random().toString(36).slice(2, 10);
/** 972547798676 -> 054-779-8676; other countries as +digits. */
export const phoneText = (p: string) => (/^9725\d{8}$/.test(p) ? `0${p.slice(3, 5)}-${p.slice(5, 8)}-${p.slice(8)}` : /^\d/.test(p) && !p.startsWith('0') ? `+${p}` : p);
