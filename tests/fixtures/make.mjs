// Writes events.json and orders.json: node --experimental-strip-types tests/fixtures/make.mjs
import { writeFileSync } from 'node:fs';
import { planSeats } from '../../src/lib/plan.ts';

const poster = (w, h, bg, text) =>
  'data:image/svg+xml,' +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><rect width="${w}" height="${h}" fill="${bg}"/><rect x="24" y="24" width="${w - 48}" height="${h - 48}" fill="none" stroke="#fff" stroke-width="6"/><text x="48" y="120" font-family="sans-serif" font-size="72" font-weight="900" fill="#fff">${text}</text><text x="48" y="${h - 56}" font-family="sans-serif" font-size="34" fill="#fff">bottom line of the poster</text></svg>`,
  );
const all = (s) => ({ ru: s, en: s, he: s });

const plan = {
  v: 1, w: 1200, h: 800,
  zones: [
    { key: 'front1', kind: 'seats', color: '#4aa8ff', name: { ru: 'Партер', en: 'Stalls', he: 'אולם' } },
    { key: 'table1', kind: 'seats', color: '#ff6b5e', name: { ru: 'Столы', en: 'Tables', he: 'שולחנות' } },
    { key: 'stand1', kind: 'standing', color: '#4ecb8f', name: { ru: 'Танцпол', en: 'Dance floor', he: 'רחבה' } },
  ],
  items: [
    { id: 'stage001', type: 'stage', x: 600, y: 70, rot: 0, w: 500, h: 70, label: { ru: 'Сцена', en: 'Stage', he: 'במה' } },
    { id: 'rows0001', type: 'rows', zone: 'front1', x: 600, y: 250, rot: 0, rows: [1, 2, 3, 4].map((n) => ({ label: String(n), seats: 12 })), seatStart: 1, reverse: false, gapX: 34, gapY: 38, curve: 20, aisles: [6], off: [] },
    { id: 'tabl0001', type: 'table', zone: 'table1', x: 250, y: 520, rot: 0, shape: 'round', label: '1', seats: 6, w: 80, h: 80, off: [] },
    { id: 'tabl0002', type: 'table', zone: 'table1', x: 950, y: 520, rot: 0, shape: 'round', label: '2', seats: 6, w: 80, h: 80, off: [] },
    { id: 'stnd0001', type: 'standing', zone: 'stand1', x: 600, y: 600, rot: 0, w: 380, h: 200, capacity: 100 },
  ],
};
const types = [
  { id: 't-front', zone: 'front1', kind: 'seat', name: { ru: 'Партер', en: 'Stalls', he: 'אולם' }, price: 150, color: '#4aa8ff', left: null },
  { id: 't-table', zone: 'table1', kind: 'seat', name: { ru: 'Место за столом', en: 'Table seat', he: 'מקום ליד שולחן' }, price: 220, color: '#ff6b5e', left: null },
  { id: 't-stand', zone: 'stand1', kind: 'entry', name: { ru: 'Танцпол, стоя', en: 'Dance floor, standing', he: 'רחבה, עמידה' }, price: 76.5, color: '#4ecb8f', left: 7 },
];
const seats = planSeats(plan).map((s, i) => ({ k: s.key, t: s.zone === 'front1' ? 't-front' : 't-table', busy: i % 7 === 3 }));

const base = {
  source: '2m', summary: {}, description: {}, place: { ru: 'Зал «Гехаль», Ришон-ле-Цион', en: 'Heichal Hall, Rishon LeZion', he: 'היכל התרבות, ראשון לציון' },
  address: { ru: 'Яаков Ганз 1', en: '1 Yaakov Ganz St', he: 'יעקב גנץ 1' }, poster: null, poster_small: null,
  price_from: 80, price_to: 80, state: 'open', map_url: '', max_per_order: 10, pay_note: {}, plan: null, seats: [], signup_url: null,
  types: [{ id: 't-entry', zone: null, kind: 'entry', name: { ru: 'Входной билет', en: 'Entry', he: 'כרטיס כניסה' }, price: 80, color: '#ffe500', left: null }],
};
const ev = (id, starts, extra) => {
  const e = { ...base, id, slug: id, starts_at: starts, ends_at: new Date(Date.parse(starts) + 3 * 3600_000).toISOString(), ...extra };
  if (e.poster) e.poster_small = e.poster;
  return e;
};

const events = [
  ev('winter-night', '2027-01-09T17:00:00Z', {
    title: { ru: 'Зимний вечер танца', en: 'Winter dance night', he: 'ערב ריקוד חורפי' },
    summary: { ru: 'Живая музыка, шоу пар и открытый танцпол до полуночи.', en: 'Live music, couples on stage and an open floor till midnight.', he: 'מוזיקה חיה, מופעי זוגות ורחבה פתוחה עד חצות.' },
    description: {
      ru: 'Большой вечер для всех, кто любит танцевать.\n\nВ программе:\nшоу пар\nживая музыка\nоткрытый танцпол\n\nПодробности: https://2mmedia.co/ru/about.html. <b>Это не разметка</b>',
      en: 'A big night for everyone who likes to dance.\n\nOn the programme:\nshow couples\nlive music\nan open floor\n\nMore: https://2mmedia.co/en/about.html. <b>not markup</b>',
      he: 'ערב גדול לכל מי שאוהב לרקוד.\n\nבתוכנית:\nמופעי זוגות\nמוזיקה חיה\nרחבה פתוחה\n\nפרטים: https://2mmedia.co/he/about.html',
    },
    poster: poster(600, 900, '#7a1f3d', 'PORTRAIT'), price_from: 76.5, price_to: 220, plan, types, seats,
  }),
  ev('studio-talk', '2027-01-20T16:00:00Z', {
    title: { ru: 'Встреча о видео для брендов', en: 'A talk on video for brands', he: 'מפגש על וידאו למותגים' },
    summary: { ru: 'Как снимать ролики, которые досматривают.', en: 'How to make videos people watch to the end.', he: 'איך עושים סרטונים שצופים בהם עד הסוף.' },
    poster: poster(900, 900, '#14406b', 'SQUARE'),
  }),
  ev('long-title', '2027-02-05T18:00:00Z', {
    title: { ru: 'Международный благотворительный фестиваль современной хореографии и электронной музыки', en: 'The international charity festival of contemporary choreography and electronic music', he: 'הפסטיבל הבינלאומי לכוריאוגרפיה עכשווית ומוזיקה אלקטרונית למען הקהילה' },
  }),
  ev('open-air', '2027-03-12T15:00:00Z', {
    title: { ru: 'Опен-эйр у моря', en: 'Open air by the sea', he: 'מסיבה על הים' },
    summary: { ru: 'Вход свободный, нужен только билет.', en: 'Free entry, you only need a ticket.', he: 'הכניסה חופשית, צריך רק כרטיס.' },
    poster: poster(1200, 700, '#1d5c45', 'LANDSCAPE'), price_from: 0, price_to: 0,
    types: [{ ...base.types[0], price: 0 }],
  }),
  ev('sold-out', '2027-01-30T17:00:00Z', { title: { ru: 'Камерный концерт', en: 'Chamber concert', he: 'קונצרט קאמרי' }, state: 'soldout', types: [{ ...base.types[0], left: 0 }] }),
  ev('called-off', '2027-02-18T17:00:00Z', { title: { ru: 'Мастер-класс по свету', en: 'Lighting workshop', he: 'סדנת תאורה' }, state: 'cancelled', poster: poster(600, 800, '#5b4a12', 'LIGHT') }),
  ev('autumn-gala', '2026-10-15T16:00:00Z', { title: { ru: 'Осенний гала-вечер', en: 'Autumn gala', he: 'גאלה של סתיו' }, state: 'past', poster: poster(600, 900, '#7a3b10', 'GALA') }),
  ev('summer-show', '2026-07-02T16:00:00Z', { title: { ru: 'Летнее шоу', en: 'Summer show', he: 'מופע קיץ' }, state: 'past' }),
  ev('etude-11111111', '2027-01-16T14:00:00Z', {
    source: 'etude', title: { ru: 'Лекция Pro-Am', en: 'Pro-Am lecture', he: 'הרצאת Pro-Am' },
    summary: all('Pro-Am'), description: { ru: 'Открытая лекция в школе ETUDE.', en: 'An open lecture at ETUDE.', he: 'הרצאה פתוחה ב-ETUDE.' },
    place: all('ETUDE Dance School'), types: [], max_per_order: 1, signup_url: 'https://etude.ristar.co/signup/?e=11111111', price_from: 50, price_to: 50,
  }),
];

const card = events[0];
const ticket = (n, extra) => ({
  id: `tk-${n}`, code: `2M1.fixture-ticket-code-${n}-0123456789abcdef`, short: `K7Q${n}-M2P${n}`, n, type_name: types[0].name, color: types[0].color,
  place: 'row', row: '2', seat: String(4 + n), price: 150, amount: 135, paid: false, entered_at: null, status: 'valid', ...extra,
});
const order = (token, tickets, extra) => ({
  id: `o-${token}`, code: 'A1B2C3', token, lang: 'ru', name: 'Анна Коган', created_at: '2026-12-27T10:00:00Z', status: 'active',
  subtotal: 150 * tickets.length, discount: 15 * tickets.length, total: 135 * tickets.length, promo_code: 'WINTER10',
  due: tickets.filter((x) => !x.paid && x.status === 'valid').reduce((a, x) => a + x.amount, 0), can_cancel: tickets.every((x) => !x.paid),
  event: { id: card.id, slug: card.slug, title: card.title, place: card.place, address: card.address, starts_at: card.starts_at, ends_at: card.ends_at, poster: card.poster, poster_small: card.poster, status: 'published', map_url: '', pay_note: {} },
  tickets, ...extra,
});
const orders = {
  unpaid: order('unpaid', [ticket(1), ticket(2), ticket(3, { place: null, row: null, seat: null, type_name: types[2].name, amount: 68.85 })]),
  paid: order('paid', [ticket(1, { paid: true })]),
  used: order('used', [ticket(1, { paid: true, entered_at: '2027-01-09T17:05:00Z' }), ticket(2, { status: 'cancelled' })]),
};

const out = (name, data) => writeFileSync(new URL(name, import.meta.url), JSON.stringify(data, null, 1) + '\n');
out('events.json', events);
out('orders.json', orders);
