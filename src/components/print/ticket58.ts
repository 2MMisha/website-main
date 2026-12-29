// A ticket on 58 mm paper (ESC/POS printers, PT-210 and the like): Russian and Hebrew on the same ticket,
// a QR code, and a tear-off stub "Контроль / ביקורת". The ticket lies on its side: it is drawn wide and turned
// for printing, which takes a third less paper. It goes out as one picture 384 dots across the paper,
// so both alphabets print the same on any printer, without code pages or a driver.
import QRCode from 'qrcode';
import { money, timeRange, tr } from '../../lib/format';
import type { L10n, OrderView, TicketView } from '../../lib/types';

export const DOTS = 384; // 48 mm, 8 dots per mm: what every 58 mm printer can print
const EDGE = 22; // white space along both edges of the paper, on top of what is left outside the picture: paper shifts a little
const HIGH = DOTS - 2 * EDGE;
const START = 8; // white space before the QR
const TEXT = 388;
const STUB = 172;

let fonts: Promise<unknown> | undefined;
/** The site's print font has Latin, Cyrillic and Hebrew. Without it the system font is used. */
const loadFonts = () => (fonts ??= Promise.all((['500', '800'] as const).map(async (weight) => {
  document.fonts.add(await new FontFace('Ticket58', `url(/assets/fonts/rubik-${weight}.ttf)`, { weight }).load());
})).catch(() => { fonts = undefined; }));

const isHebrew = (s: string) => /[\u0590-\u05ff]/.test(s);
const numericDate = (iso: string) => new Intl.DateTimeFormat('ru-RU', { timeZone: 'Asia/Jerusalem', day: '2-digit', month: '2-digit', year: 'numeric' }).format(new Date(iso));

const setFont = (g: CanvasRenderingContext2D, px: number, bold: boolean) => { g.font = `${bold ? 800 : 500} ${px}px Ticket58, Rubik, Arial, sans-serif`; };
const CAP = 0.7; // height of a capital letter, in font sizes
const TAIL = 0.18; // what hangs below the line

const wrap = (g: CanvasRenderingContext2D, text: string, width: number): string[] => {
  const fits = (t: string) => g.measureText(t).width <= width;
  if (fits(text)) return text ? [text] : [];
  const comma = text.indexOf(', '); // an address breaks after the street
  if (comma > 0 && fits(text.slice(0, comma + 1)) && fits(text.slice(comma + 2))) return [text.slice(0, comma + 1), text.slice(comma + 2)];
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(/\s+/).filter(Boolean)) {
    if (line && g.measureText(`${line} ${word}`).width > width) { lines.push(line); line = word; } else line = line ? `${line} ${word}` : word;
  }
  return line ? [...lines, line] : lines;
};
/** The biggest size, up to `px`, at which the text takes no more than `max` lines. */
function fit(g: CanvasRenderingContext2D, text: string, px: number, bold: boolean, width: number, max: number) {
  for (px = Math.round(px); ; px--) {
    setFont(g, px, bold);
    const lines = wrap(g, text, width);
    if ((lines.length <= max && lines.every((l) => g.measureText(l).width <= width)) || px <= 12) return { px, lines: lines.slice(0, max) };
  }
}

/** One piece of a column: its height, and how to draw it with its top at y. */
interface Block { h: number; draw: (y: number) => void }

/** The pieces of one column, `wide` dots from `left`. Russian keeps to the left edge, Hebrew to the right one. */
function blocks(g: CanvasRenderingContext2D, left: number, wide: number) {
  const right = left + wide;
  const put = (text: string, at: number, base: number, align: CanvasTextAlign) => {
    g.direction = isHebrew(text) ? 'rtl' : 'ltr';
    g.textAlign = align;
    g.fillText(text, at, base);
  };
  const side = (text: string, base: number) => (isHebrew(text) ? put(text, right, base, 'right') : put(text, left, base, 'left'));
  const text = (value: string, size: number, bold: boolean, max: number, width: number, place: (line: string, base: number) => void): Block => {
    const { px, lines } = fit(g, value, size, bold, width, max);
    const step = px * 1.16;
    return {
      h: (lines.length - 1) * step + px * (CAP + TAIL),
      draw: (y) => { setFont(g, px, bold); lines.forEach((line, i) => place(line, y + px * CAP + i * step)); },
    };
  };
  const stack = (list: Block[], gap: number): Block => ({
    h: list.reduce((sum, x) => sum + x.h, gap * (list.length - 1)),
    draw: (y) => { for (const x of list) { x.draw(y); y += x.h + gap; } },
  });
  const b = {
    stack,
    line: (value: string, px: number, bold = true, max = 1) => text(value, px, bold, max, wide, side),
    middle: (value: string, px: number, bold = true, max = 1) => text(value, px, bold, max, wide, (l, base) => put(l, left + wide / 2, base, 'center')),
    /** The same thing in two languages, one line each, never mixed in a line. */
    both: ([ru, he]: Two, px: number, max: number) => {
      const size = Math.min(fit(g, ru, px, true, wide, max).px, fit(g, he, px, true, wide, max).px);
      return stack((ru === he ? [ru] : [ru, he]).map((v) => b.line(v, size, true, max)), size * 0.3);
    },
    /** One line: Russian on the left, Hebrew on the right. */
    pair: ([ru, he]: Two, px: number, bold = true): Block => {
      if (ru === he) return b.line(ru, px, bold);
      while (px > 13 && (setFont(g, px, bold), g.measureText(ru).width + g.measureText(he).width + 16 > wide)) px--;
      return { h: px * (CAP + TAIL), draw: (y) => { setFont(g, px, bold); put(ru, left, y + px * CAP, 'left'); put(he, right, y + px * CAP, 'right'); } };
    },
    /** Two columns: Russian lines on the left, Hebrew lines on the right. */
    halves: (rows: { value: Two; bold: boolean }[], px: number): Block => {
      const half = (wide - 18) / 2;
      const make = (n: 0 | 1) => stack(rows.filter((r) => r.value[n]).map((r) => text(r.value[n], px, r.bold, 2, half, side)), px * 0.2);
      if (rows.every((r) => r.value[0] === r.value[1])) return stack(rows.filter((r) => r.value[0]).map((r) => b.line(r.value[0], px, r.bold, 2)), px * 0.2);
      const [ru, he] = [make(0), make(1)];
      return { h: Math.max(ru.h, he.h), draw: (y) => { ru.draw(y); he.draw(y); } };
    },
    rule: (): Block => ({ h: 2, draw: (y) => g.fillRect(left, Math.round(y), wide, 2) }),
    /** White on black: only for money still to be paid. */
    alarm: (inner: Block): Block => ({
      h: inner.h + 18,
      draw: (y) => { g.fillRect(left - 5, Math.round(y), wide + 10, Math.round(inner.h + 18)); g.fillStyle = '#fff'; inner.draw(y + 10); g.fillStyle = '#000'; },
    }),
    /** Big numbers with their two names beside them: Russian above, Hebrew below. */
    seats: (list: [string, string, string][], px: number): Block => {
      const one = wide / list.length;
      return {
        h: px * CAP,
        draw: (y) => list.forEach(([ru, value, he], i) => {
          const from = left + i * one;
          setFont(g, 21, false);
          const names = Math.max(g.measureText(ru).width, g.measureText(he).width);
          const { px: size } = fit(g, value, px, true, one - names - 24, 1);
          setFont(g, size, true);
          put(value, from, y + px * CAP, 'left');
          const at = from + g.measureText(value).width + 12;
          setFont(g, 21, false);
          put(ru, at, y + 21 * CAP, 'left');
          put(he, at, y + px * CAP, 'left');
        }),
      };
    },
    /** The same for the narrow stub: the names above and below the number. */
    numbers: (list: [string, string, string][], px: number): Block => {
      const one = wide / list.length;
      const small = 17;
      const top = small * (CAP + TAIL) + 6;
      return {
        h: top + px * CAP + 8 + small * CAP,
        draw: (y) => list.forEach(([ru, value, he], i) => {
          const mid = left + (i + 0.5) * one;
          setFont(g, small, false);
          put(ru, mid, y + small * CAP, 'center');
          put(he, mid, y + top + px * CAP + 8 + small * CAP, 'center');
          setFont(g, fit(g, value, px, true, one - 10, 1).px, true);
          put(value, mid, y + top + px * CAP, 'center');
        }),
      };
    },
  };
  return b;
}
type Two = readonly [ru: string, he: string];

/** Spreads the pieces evenly from the top edge to the bottom one, so that all columns begin and end together. */
function spread(build: (k: number) => Block[]) {
  // `k` makes everything in the column smaller until there is air between the pieces.
  for (let k = 1; ; k -= 0.03) {
    const list = build(k);
    const gap = (HIGH - list.reduce((sum, x) => sum + x.h, 0)) / Math.max(1, list.length - 1);
    if (gap < 11 && k > 0.6) continue;
    let y = EDGE;
    for (const x of list) { x.draw(y); y += x.h + gap; }
    return;
  }
}

const paper = (w: number, h: number) => {
  const c = Object.assign(document.createElement('canvas'), { width: w, height: h });
  const g = c.getContext('2d', { willReadFrequently: true })!;
  g.fillStyle = '#fff';
  g.fillRect(0, 0, w, h);
  g.fillStyle = '#000';
  return [c, g] as const;
};

/** The ticket as a person reads it: QR, details, then the stub to tear off. */
export function drawTicket(o: OrderView, x: TicketView): HTMLCanvasElement {
  const qr = QRCode.create(x.code, { errorCorrectionLevel: 'M' }).modules;
  const dot = Math.max(5, Math.floor(260 / qr.size)); // whole dots: sharp edges, read at the first try
  const code = dot * qr.size;
  const text = START + code + 32; // white space a scanner needs next to the QR
  const tear = text + TEXT + 16;
  const [canvas, g] = paper(tear + 3 + 16 + STUB + 5, DOTS);

  const e = o.event;
  const two = (v: L10n): Two => [tr(v, 'ru'), tr(v, 'he')];
  const type = two(x.type_name);
  const [date, time] = [numericDate(e.starts_at), timeRange(e.starts_at)];
  const price = money(x.amount);
  const paid: Two = x.amount > 0 ? [`Оплачено ${price}`, 'שולם'] : ['Бесплатно', 'חינם'];
  const due: Two | null = !x.paid && x.amount > 0 ? [`К оплате ${price}`, 'לתשלום'] : null;
  const table = x.place === 'table';
  const seat: [string, string, string][] = x.place ? [
    ...(x.row ? [[table ? 'Стол' : 'Ряд', x.row, table ? 'שולחן' : 'שורה'] as [string, string, string]] : []),
    ...(x.seat ? [['Место', x.seat, 'מקום'] as [string, string, string]] : []),
  ] : [];

  const a = blocks(g, START, code);
  spread((k) => [
    a.middle('2M MEDIA', 32 * k),
    { h: code, draw: (y) => { for (let r = 0; r < qr.size; r++) for (let c = 0; c < qr.size; c++) if (qr.get(r, c)) g.fillRect(START + c * dot, Math.round(y) + r * dot, dot, dot); } },
    a.middle(x.short, 38 * k),
  ]);

  const m = blocks(g, text, TEXT);
  spread((k) => [
    m.both(two(e.title), 30 * k, 2),
    m.pair([date, time], 48),
    m.halves([{ value: two(e.place), bold: true }, { value: two(e.address), bold: false }], 19 * k),
    m.rule(),
    ...(seat.length ? [m.seats(seat, 62 * k), ...(due ? [] : [m.rule()])] : [m.pair(type, 34 * k)]),
    due ? m.alarm(m.pair(due, 26 * k)) : m.pair(seat.length && type[0] ? [`${type[0]}, ${paid[0].toLowerCase()}`, `${type[1]}, ${paid[1]}`] : paid, 22),
  ]);

  for (let at = 0; at < DOTS; at += 16) g.fillRect(tear, at, 3, 9); // tear here

  const s = blocks(g, tear + 19, STUB);
  spread((k) => [
    s.stack([s.middle('КОНТРОЛЬ', 32), s.middle('ביקורת', 32)], 5),
    s.rule(),
    s.stack([s.middle(date, 28), s.middle(time, 28 * k)], 6),
    seat.length ? s.numbers(seat, 50 * k) : s.stack((type[0] === type[1] ? [type[0]] : type).map((v) => s.middle(v, 26 * k, true, 2)), 6),
    s.rule(),
    due ? s.alarm(s.stack([s.middle(due[0], 19), s.middle(due[1], 19)], 4)) : s.middle(x.amount > 0 ? price : paid[0], 24 * k),
    s.middle(x.short, 32),
  ]);
  return canvas;
}

/** Turned by a quarter for the paper: its width is the height of the ticket. */
function turned(ticket: HTMLCanvasElement): HTMLCanvasElement {
  const [canvas, g] = paper(DOTS, ticket.width);
  g.translate(DOTS, 0);
  g.rotate(Math.PI / 2);
  g.drawImage(ticket, 0, 0);
  return canvas;
}

/** Every valid ticket of the order, or only the asked one. */
export async function ticketCanvases(o: OrderView, only?: string): Promise<HTMLCanvasElement[]> {
  await loadFonts();
  return o.tickets.filter((x) => x.status === 'valid' && (!only || x.id === only)).map((x) => turned(drawTicket(o, x)));
}

/** ESC/POS: the picture in bands of 96 rows (cheap printers have small buffers), then paper feed and cut. */
export function escpos(pictures: HTMLCanvasElement[]): Uint8Array {
  const out: number[] = [0x1b, 0x40, 0x1b, 0x61, 1]; // reset; in the middle of the paper: some 58 mm printers print 48 mm wide, others up to 55
  pictures.forEach((c, n) => {
    const wide = c.width / 8;
    const px = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
    for (let top = 0; top < c.height; top += 96) {
      const rows = Math.min(96, c.height - top);
      out.push(0x1d, 0x76, 0x30, 0, wide & 255, wide >> 8, rows & 255, rows >> 8); // GS v 0
      for (let row = top; row < top + rows; row++) {
        for (let b = 0; b < wide; b++) {
          let byte = 0;
          for (let bit = 0; bit < 8; bit++) if (px[(row * c.width + b * 8 + bit) * 4]! < 150) byte |= 128 >> bit;
          out.push(byte);
        }
      }
    }
    // A little paper between tickets, enough after the last one to bring its end past the tear bar (4 lines were 5 to 7 mm short on a PT-210); cut where there is a cutter.
    out.push(0x1b, 0x64, n < pictures.length - 1 ? 2 : 6, 0x1d, 0x56, 0x42, 0);
  });
  return new Uint8Array(out);
}
