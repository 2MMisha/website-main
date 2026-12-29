// A ticket on 58 mm paper (ESC/POS printers, PT-210 and the like): Hebrew first, big and bold, Russian under it
// as a small translation, a QR code, and a tear-off stub "Контроль / ביקורת". The ticket lies on its side: it is drawn wide and turned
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
const SMALL = 0.52; // Russian next to Hebrew, under it
const SMALL2 = 0.7; // and in the same line

const wrap = (g: CanvasRenderingContext2D, text: string, width: number): string[] => {
  const fits = (t: string) => g.measureText(t).width <= width;
  if (fits(text)) return text ? [text] : [];
  // A title breaks after a sentence, an address after the street.
  for (const stop of ['. ', ', ']) {
    const at = text.indexOf(stop);
    if (at > 0 && fits(text.slice(0, at + 1)) && fits(text.slice(at + 2))) return [text.slice(0, at + 1), text.slice(at + 2)];
  }
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(/\s+/).filter(Boolean)) {
    if (line && g.measureText(`${line} ${word}`).width > width) { lines.push(line); line = word; } else line = line ? `${line} ${word}` : word;
  }
  lines.push(line);
  if (lines.length !== 2) return lines;
  // Two lines of about the same length, no single word left alone.
  const words = text.split(/\s+/).filter(Boolean);
  const splits = words.slice(1).map((_, i) => [words.slice(0, i + 1).join(' '), words.slice(i + 1).join(' ')]);
  const longest = (pair: string[]) => Math.max(...pair.map((l) => g.measureText(l).width));
  return splits.reduce((best, pair) => (longest(pair) < longest(best) ? pair : best), lines);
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
    /** Hebrew big and bold, the Russian translation small under it. */
    title: ([ru, he]: Two, px: number, max: number) => stack([b.line(he, px, true, max), ...(ru === he ? [] : [b.line(ru, px * SMALL, false, max)])], px * 0.24),
    titleMiddle: ([ru, he]: Two, px: number, max = 1, bold = false) => stack([b.middle(he, px, true, max), ...(ru === he ? [] : [b.middle(ru, px * SMALL, bold, max)])], px * 0.2),
    /** One line: Hebrew big on the right, Russian small on the left. */
    pair: ([ru, he]: Two, px: number): Block => {
      if (ru === he) return b.line(he, px);
      const width = (text: string, size: number, bold: boolean) => (setFont(g, size, bold), g.measureText(text).width);
      while (px > 15 && width(he, px, true) + width(ru, px * SMALL2, false) + 16 > wide) px--;
      return {
        h: px * (CAP + TAIL),
        draw: (y) => { setFont(g, px, true); put(he, right, y + px * CAP, 'right'); setFont(g, px * SMALL2, false); put(ru, left, y + px * CAP, 'left'); },
      };
    },
    /** Two equal values at the two ends of a line. */
    ends: (from: string, to: string, px: number): Block => {
      while ((setFont(g, px, true), g.measureText(from).width + g.measureText(to).width + 16 > wide)) px--;
      return { h: px * (CAP + TAIL), draw: (y) => { setFont(g, px, true); put(from, left, y + px * CAP, 'left'); put(to, right, y + px * CAP, 'right'); } };
    },
    /** Two columns: Russian lines on the left, Hebrew lines on the right. */
    halves: (rows: { value: Two; bold: boolean }[], px: number): Block => {
      const hebrew = wide * 0.56;
      const make = (n: 0 | 1) => stack(rows.filter((r) => r.value[n]).map((r) => text(r.value[n], n ? px : px * SMALL2, n ? r.bold : false, 2, n ? hebrew : wide - hebrew - 14, side)), px * 0.2);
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
    /** Big numbers, read from the right: the name in Hebrew with the Russian under it, then the number. */
    seats: (list: Seat[], px: number): Block => {
      const one = wide / list.length;
      const big = px * 0.5;
      const small = px * 0.28;
      return {
        h: px * CAP,
        draw: (y) => list.forEach(([ru, value, he], i) => {
          const from = right - i * one;
          setFont(g, big, true);
          let names = g.measureText(he).width;
          put(he, from, y + big * CAP, 'right');
          setFont(g, small, false);
          names = Math.max(names, g.measureText(ru).width);
          put(ru, from, y + px * CAP, 'right');
          setFont(g, fit(g, value, px, true, one - names - 26, 1).px, true);
          put(value, from - names - 14, y + px * CAP, 'right');
        }),
      };
    },
    /** The same for the narrow stub: Hebrew above the number, Russian below it. */
    numbers: (list: Seat[], px: number): Block => {
      const one = wide / list.length;
      const [big, small] = [px * 0.5, px * 0.3];
      const top = big * (CAP + TAIL) + 6;
      return {
        h: top + px * CAP + 7 + small * (CAP + TAIL),
        draw: (y) => list.forEach(([ru, value, he], i) => {
          const mid = right - (i + 0.5) * one;
          setFont(g, big, true);
          put(he, mid, y + big * CAP, 'center');
          setFont(g, small, false);
          put(ru, mid, y + top + px * CAP + 7 + small * CAP, 'center');
          setFont(g, fit(g, value, px, true, one - 10, 1).px, true);
          put(value, mid, y + top + px * CAP, 'center');
        }),
      };
    },
  };
  return b;
}
type Two = readonly [ru: string, he: string];
type Seat = readonly [ru: string, value: string, he: string];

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
  const paid: Two = x.amount > 0 ? ['Оплачено', `שולם ${price}`] : ['Бесплатно', 'חינם'];
  const due: Two | null = !x.paid && x.amount > 0 ? ['К оплате', `לתשלום ${price}`] : null;
  const table = x.place === 'table';
  const seat: Seat[] = x.place ? [
    ...(x.row ? [[table ? 'Стол' : 'Ряд', x.row, table ? 'שולחן' : 'שורה'] as Seat] : []),
    ...(x.seat ? [['Место', x.seat, 'מקום'] as Seat] : []),
  ] : [];

  const a = blocks(g, START, code);
  spread((k) => [
    a.middle('2M MEDIA', 32 * k),
    { h: code, draw: (y) => { for (let r = 0; r < qr.size; r++) for (let c = 0; c < qr.size; c++) if (qr.get(r, c)) g.fillRect(START + c * dot, Math.round(y) + r * dot, dot, dot); } },
    a.middle(x.short, 38 * k),
  ]);

  const m = blocks(g, text, TEXT);
  spread((k) => [
    m.title(two(e.title), 40 * k, 2),
    m.ends(time, date, 48 * k),
    m.halves([{ value: two(e.place), bold: true }, { value: two(e.address), bold: false }], 23 * k),
    m.rule(),
    ...(seat.length ? [m.seats(seat, 66 * k), ...(due ? [] : [m.rule()])] : [m.pair(type, 34 * k)]),
    due ? m.alarm(m.pair(due, 30 * k)) : m.pair(seat.length && type[0] ? [`${type[0]}, ${paid[0].toLowerCase()}`, `${type[1]}, ${paid[1]}`] : paid, 26 * k),
  ]);

  for (let at = 0; at < DOTS; at += 16) g.fillRect(tear, at, 3, 9); // tear here

  const s = blocks(g, tear + 19, STUB);
  spread((k) => [
    s.titleMiddle(['КОНТРОЛЬ', 'ביקורת'], 50 * k, 1, true),
    s.rule(),
    s.stack([s.middle(date, 28), s.middle(time, 28 * k)], 6),
    seat.length ? s.numbers(seat, 50 * k) : s.titleMiddle(type, 34 * k, 2),
    s.rule(),
    due ? s.alarm(s.titleMiddle(due, 26 * k)) : x.amount > 0 ? s.middle(price, 24 * k) : s.titleMiddle(paid, 28 * k),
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
    // A little paper between tickets, enough after the last one to bring its end past the tear bar; cut where there is a cutter.
    // Found out on the owner's PT-210: six empty lines were still 5 mm short, so 40 white rows (5 mm) go before them.
    if (n === pictures.length - 1) out.push(0x1d, 0x76, 0x30, 0, wide & 255, wide >> 8, 40, 0, ...new Array<number>(wide * 40).fill(0));
    out.push(0x1b, 0x64, n < pictures.length - 1 ? 2 : 6, 0x1d, 0x56, 0x42, 0);
  });
  return new Uint8Array(out);
}
