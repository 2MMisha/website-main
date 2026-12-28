// The ticket as a PDF: one A5 page per ticket, a bone stub with a perforated edge on black.
// All positions are written for left-to-right, measured from the top; Hebrew mirrors them.
import { PDFDocument, type PDFFont, type PDFImage, type PDFPage, rgb } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import bidiFactory from 'bidi-js';
import QRCode from 'qrcode';
import { env, type Lang, money, type Order, pick, type Ticket, when } from './shared.ts';
import { mark, media } from './logo.ts';

const W = 419.53, H = 595.28;
const BLACK = rgb(0, 0, 0), BONE = rgb(0.953, 0.945, 0.918), YELLOW = rgb(1, 0.898, 0), GREY = rgb(0.37, 0.36, 0.34), WHITE = rgb(1, 1, 1);

const T = {
  ru: { order: 'Заказ', of: 'Билет {n} из {m}', guest: 'Гость', price: 'Цена', type: 'Билет', row: 'Ряд', table: 'Стол', seat: 'Место', paid: 'Оплачено', unpaid: 'Не оплачено:', due: 'к оплате {x}', cancelled: 'Мероприятие отменено', manual: 'Код для ввода вручную', once: 'Один билет: один вход' },
  en: { order: 'Order', of: 'Ticket {n} of {m}', guest: 'Guest', price: 'Price', type: 'Ticket', row: 'Row', table: 'Table', seat: 'Seat', paid: 'Paid', unpaid: 'Not paid:', due: '{x} to pay', cancelled: 'Event cancelled', manual: 'Code to type by hand', once: 'One ticket, one entry' },
  he: { order: 'הזמנה', of: 'כרטיס {n} מתוך {m}', guest: 'שם', price: 'מחיר', type: 'כרטיס', row: 'שורה', table: 'שולחן', seat: 'מקום', paid: 'שולם', unpaid: 'לא שולם:', due: 'לתשלום {x}', cancelled: 'האירוע בוטל', manual: 'קוד להקלדה ידנית', once: 'כרטיס אחד, כניסה אחת' },
};

// ---------- Fonts: fetched once, kept in memory ----------
const RAW = 'https://raw.githubusercontent.com/2MMisha/website-main';
let fontBytes: Promise<Uint8Array[]> | null = null;
async function loadFonts(): Promise<Uint8Array[]> {
  const bases = env('FONT_BASE') ? env('FONT_BASE').split(',') : [
    'https://2mmedia.co/assets/fonts', `${RAW}/main/public/assets/fonts`, `${RAW}/claude/eager-knuth-c44jij/public/assets/fonts`,
  ];
  for (const base of bases) {
    try {
      return await Promise.all(['rubik-500.ttf', 'rubik-800.ttf'].map(async (name) => {
        const res = await fetch(`${base}/${name}`, { signal: AbortSignal.timeout(4000) });
        const b = new Uint8Array(await res.arrayBuffer());
        if (!res.ok || b[0] !== 0 || b[1] !== 1) throw new Error('not a font'); // a 404 page, for example
        return b;
      }));
    } catch { /* the next address */ }
  }
  throw new Error('FontsUnavailable');
}
function fonts() {
  return (fontBytes ??= loadFonts().catch((e) => {
    fontBytes = null;
    throw e;
  }));
}

// The poster is a small decoration: two seconds, JPEG only, never a reason to fail.
let posterCache: { url: string; bytes: Uint8Array | null } | null = null;
async function poster(url: string | null): Promise<Uint8Array | null> {
  if (!url || !/^https?:\/\//.test(url)) return null;
  if (posterCache?.url === url) return posterCache.bytes;
  let bytes: Uint8Array | null = null;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(2000) });
    if (res.ok && Number(res.headers.get('content-length') ?? 0) <= 600_000) {
      const b = new Uint8Array(await res.arrayBuffer());
      if (b[0] === 0xff && b[1] === 0xd8 && b.length <= 600_000) bytes = b;
    } else await res.body?.cancel();
  } catch { /* no picture */ }
  posterCache = { url, bytes };
  return bytes;
}

// ---------- Right-to-left text ----------
const bidi = bidiFactory();
/** One line cut into runs in the order they stand on the page. */
function runs(text: string, rtl: boolean): string[] {
  if (!rtl && !/[\u0590-\u08ff]/.test(text)) return [text];
  const levels = bidi.getEmbeddingLevels(text, rtl ? 'rtl' : 'ltr');
  const order: number[] = bidi.getReorderedIndices(text, levels);
  const mirrored: Map<number, string> = bidi.getMirroredCharactersMap(text, levels.levels);
  const out: string[] = [];
  for (let i = 0; i < order.length;) {
    const level = levels.levels[order[i]];
    const step = level % 2 ? -1 : 1;
    let j = i + 1;
    while (j < order.length && order[j] === order[j - 1] + step && levels.levels[order[j]] === level) j++;
    const idx = order.slice(i, j).sort((a, b) => a - b);
    const chars = idx.map((k) => mirrored.get(k) ?? text[k]);
    // fontkit itself turns a run with Hebrew letters around; anything else in a right-to-left run we turn.
    out.push(level % 2 && !/[\u05d0-\u05ea]/.test(chars.join('')) ? chars.reverse().join('') : chars.join(''));
    i = j;
  }
  return out;
}

// ---------- Drawing ----------
interface Face { font: PDFFont; has: Set<number> }
interface Box { x: number; w: number; size: number; face: Face; color?: ReturnType<typeof rgb>; align?: 'start' | 'center' | 'end' }

class Sheet {
  constructor(public page: PDFPage, public rtl: boolean) {}
  /** left edge of a box as it really lands on the page */
  x(x: number, w: number) {
    return this.rtl ? W - x - w : x;
  }
  rect(x: number, y: number, w: number, h: number, color: ReturnType<typeof rgb> | undefined, border?: number) {
    this.page.drawRectangle({ x: this.x(x, w), y: H - y - h, width: w, height: h, color, ...(border ? { borderColor: BLACK, borderWidth: border } : {}) });
  }
  dot(x: number, y: number, r: number) {
    this.page.drawCircle({ x, y: H - y, size: r, color: BLACK });
  }
  clean(s: string, face: Face) {
    return Array.from(String(s).replace(/\s+/g, ' ')).filter((c) => face.has.has(c.codePointAt(0)!)).join('').trim();
  }
  width(s: string, face: Face, size: number) {
    return runs(s, this.rtl).reduce((a, r) => a + face.font.widthOfTextAtSize(r, size), 0);
  }
  /** Word wrap; a word wider than the box is cut into pieces. */
  wrap(s: string, face: Face, size: number, w: number): string[] {
    const lines: string[] = [];
    let line = '';
    for (const word of this.clean(s, face).split(' ')) {
      const next = line ? `${line} ${word}` : word;
      if (this.width(next, face, size) <= w) {
        line = next;
        continue;
      }
      if (line) lines.push(line);
      line = word;
      while (this.width(line, face, size) > w && line.length > 1) {
        let n = line.length - 1;
        while (n > 1 && this.width(line.slice(0, n), face, size) > w) n--;
        lines.push(line.slice(0, n));
        line = line.slice(n);
      }
    }
    if (line) lines.push(line);
    return lines;
  }
  /** One already-wrapped line with its baseline `y` from the top. */
  line(s: string, y: number, b: Box) {
    const width = this.width(s, b.face, b.size);
    const align = b.align ?? 'start';
    let x = this.x(b.x, b.w);
    if (align === 'center') x += (b.w - width) / 2;
    else if ((align === 'end') !== this.rtl) x += b.w - width;
    for (const r of runs(s, this.rtl)) {
      this.page.drawText(r, { x, y: H - y, size: b.size, font: b.face.font, color: b.color ?? BLACK });
      x += b.face.font.widthOfTextAtSize(r, b.size);
    }
  }
  /** Shrinks from `size` to `min` until the text fits in `max` lines, then cuts with an ellipsis. Returns the y below. */
  text(s: string, top: number, b: Box, max = 1, min = b.size * 0.6): number {
    let size = b.size;
    let lines = this.wrap(s, b.face, size, b.w);
    while (lines.length > max && size > min) lines = this.wrap(s, b.face, --size, b.w);
    if (lines.length > max) {
      lines = lines.slice(0, max);
      let last = lines[max - 1];
      while (last && this.width(`${last}...`, b.face, size) > b.w) last = last.slice(0, -1);
      lines[max - 1] = `${last}...`;
    }
    lines.forEach((l, i) => this.line(l, top + size * 0.92 + i * size * 1.18, { ...b, size }));
    return top + lines.length * size * 1.18;
  }
}

function logo(page: PDFPage, x: number, top: number, height: number) {
  // The mark sits in the box 154..388 x 135..273 of the source SVG.
  const s = height / 138;
  for (const [list, color] of [[mark, BONE], [media, BLACK]] as const) {
    for (const [gx, gy, d] of list) page.drawSvgPath(d, { x: x + (gx - 154) * s, y: H - top - (gy - 135) * s, scale: s, color, borderWidth: 0 });
  }
}

/** QR modules as vector squares on white, 3 modules of white around (the bone paper adds more). */
function qr(sheet: Sheet, code: string, x: number, top: number, box: number) {
  const m = QRCode.create(code, { errorCorrectionLevel: 'M' }).modules;
  const unit = box / (m.size + 6);
  sheet.rect(x, top, box, box, WHITE);
  const left = sheet.x(x, box) + unit * 3; // the code itself is never mirrored
  let path = '';
  for (let r = 0; r < m.size; r++) {
    for (let c = 0; c < m.size; c++) {
      if (!m.get(r, c)) continue;
      let n = 1;
      while (c + n < m.size && m.get(r, c + n)) n++;
      path += `M${(c * unit).toFixed(2)} ${(r * unit).toFixed(2)}h${(n * unit).toFixed(2)}v${(unit + 0.05).toFixed(2)}h${(-n * unit).toFixed(2)}z`;
      c += n;
    }
  }
  sheet.page.drawSvgPath(path, { x: left, y: H - top - unit * 3, color: BLACK, borderWidth: 0 });
}

function draw(sheet: Sheet, order: Order, ticket: Ticket, total: number, medium: Face, heavy: Face, image: PDFImage | null) {
  const lang: Lang = order.lang, t = T[lang] ?? T.he, ev = order.event, rtl = sheet.rtl;
  sheet.page.drawRectangle({ x: 0, y: 0, width: W, height: H, color: BLACK });

  // Above the stub: the mark, the order and which ticket this is.
  logo(sheet.page, rtl ? W - 18 - 68 : 18, 18, 40);
  const head = { x: 160, w: W - 160 - 18, align: 'end' as const, color: BONE };
  sheet.text(`${t.order} ${order.code}`, 22, { ...head, size: 13, face: heavy });
  sheet.text(t.of.replace('{n}', String(ticket.n)).replace('{m}', String(total)), 42, { ...head, size: 10, face: medium });

  // The stub, its scalloped edges and the tear line.
  const TOP = 72, BOTTOM = 580, TEAR = 396;
  sheet.rect(18, TOP, W - 36, BOTTOM - TOP, BONE);
  for (let x = 30; x < W - 24; x += 14.3) {
    sheet.dot(x, TOP, 4);
    sheet.dot(x, BOTTOM, 4);
  }
  sheet.dot(18, TEAR, 11);
  sheet.dot(W - 18, TEAR, 11);
  for (let x = 38; x < W - 34; x += 9) sheet.dot(x, TEAR, 1.5);

  const L = 38, FULL = W - 76;
  let textW = FULL;
  if (image) {
    const scale = Math.min(72 / image.width, 92 / image.height);
    const w = image.width * scale, h = image.height * scale;
    sheet.page.drawImage(image, { x: sheet.x(W - L - w, w), y: H - 90 - h, width: w, height: h });
    textW -= 84;
  }
  // A very long title gets a fourth line at a smaller size instead of losing its end.
  const title = pick(ev.title, lang);
  const long = sheet.wrap(title, heavy, 18, textW).length > 3;
  let y = sheet.text(title, 90, { x: L, w: textW, size: long ? 18 : 26, face: heavy }, long ? 4 : 3, long ? 14 : 18) + 7;
  const d = when(ev.starts_at, lang);
  y = sheet.text(d.time, y, { x: L, w: textW, size: 18, face: heavy });
  y = sheet.text(d.date, y, { x: L, w: textW, size: 12, face: medium }, 1, 9) + 5;
  // Below the poster the lines get the full width again.
  const wide = () => (y > 186 ? FULL : textW);
  y = sheet.text(pick(ev.place, lang), y, { x: L, w: wide(), size: 12, face: heavy }, 1, 9);
  sheet.text(pick(ev.address, lang), y, { x: L, w: wide(), size: 10.5, face: medium, color: GREY }, 1, 8);

  const label = (s: string, x: number, top: number, w: number, color = GREY, align: 'start' | 'center' = 'start') =>
    sheet.text(s, top, { x, w, size: 8.5, face: medium, color, align });
  label(t.guest, L, 254, 232);
  sheet.text(order.name, 266, { x: L, w: 232, size: 14, face: heavy }, 1, 8);
  label(t.price, L + 244, 254, FULL - 244);
  sheet.text(money(ticket.amount), 266, { x: L + 244, w: FULL - 244, size: 14, face: heavy }, 1, 9);

  // The place: the biggest thing on the ticket. Yellow when paid; unpaid tickets keep the yellow for the warning.
  const unpaid = !ticket.paid && Number(ticket.amount) > 0;
  const cancelled = ev.status === 'cancelled';
  const warn = unpaid || cancelled;
  const PT = 292, PH = 86;
  sheet.rect(L, PT, FULL, PH, warn ? undefined : YELLOW, warn ? 2 : undefined);
  const type = pick(ticket.type_name, lang);
  if (ticket.place && ticket.seat) {
    sheet.text(type, PT + 6, { x: L + 12, w: FULL - 24, size: 10, face: medium, align: 'center' }, 1, 8);
    const cell = (FULL - 24) / 2;
    ([[ticket.place === 'table' ? t.table : t.row, ticket.row ?? ''], [t.seat, ticket.seat]] as const).forEach(([name, value], i) => {
      const x = L + 12 + i * cell;
      label(name, x, PT + 23, cell, BLACK, 'center');
      sheet.text(value, PT + 35, { x: x + 4, w: cell - 8, size: 40, face: heavy, align: 'center' }, 1, 12);
    });
  } else {
    label(t.type, L + 12, PT + 9, FULL - 24, BLACK, 'center');
    const lines = sheet.wrap(type, heavy, 28, FULL - 24).length;
    sheet.text(type, PT + (lines > 1 ? 24 : 34), { x: L + 12, w: FULL - 24, size: 28, face: heavy, align: 'center' }, 2, 14);
  }

  // Under the tear line: QR, payment, the short code.
  qr(sheet, ticket.code, L - 6, 406, 166);
  const x = L + 172, w = FULL - 172;
  const [first, second] = cancelled ? [t.cancelled, ''] : unpaid ? [t.unpaid, t.due.replace('{x}', money(ticket.amount))] : [t.paid, ''];
  sheet.rect(x, 412, w, 56, warn ? YELLOW : BLACK);
  const band = { x: x + 8, w: w - 16, face: heavy, color: warn ? BLACK : BONE, align: 'center' as const };
  if (second) {
    sheet.text(first, 420, { ...band, size: 14 }, 1, 9);
    sheet.text(second, 440, { ...band, size: 16 }, 1, 9);
  } else {
    sheet.text(first, cancelled ? 424 : 430, { ...band, size: 18 }, 2, 11);
  }
  label(t.manual, x, 484, w, GREY, 'center');
  sheet.text(ticket.short, 497, { x, w, size: 27, face: heavy, align: 'center' }, 1, 14);
  sheet.text(t.once, 548, { x, w, size: 9, face: medium, color: GREY, align: 'center' }, 2, 7);
}

/** One page per ticket. The same order always gives the same bytes (a resent letter must match). */
export async function ticketsPdf(order: Order, tickets: Ticket[]): Promise<Uint8Array> {
  const [[regular, bold], picture] = await Promise.all([fonts(), poster(order.event.poster_small)]);
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const face = async (bytes: Uint8Array): Promise<Face> => {
    const font = await doc.embedFont(bytes, { subset: false }); // the files are subsets already
    return { font, has: new Set(font.getCharacterSet()) };
  };
  const medium = await face(regular), heavy = await face(bold);
  let image: PDFImage | null = null;
  if (picture) {
    try {
      image = await doc.embedJpg(picture);
    } catch { /* a broken file */ }
  }
  const made = new Date(order.created_at);
  doc.setTitle(`2M Media ${order.code}`);
  doc.setProducer('2M Media');
  doc.setCreator('2M Media');
  doc.setCreationDate(made);
  doc.setModificationDate(made);
  doc.setLanguage(order.lang);
  const total = Math.max(order.tickets.filter((t) => t.status === 'valid').length, ...tickets.map((t) => t.n));
  for (const ticket of tickets) draw(new Sheet(doc.addPage([W, H]), order.lang === 'he'), order, ticket, total, medium, heavy, image);
  return doc.save();
}
