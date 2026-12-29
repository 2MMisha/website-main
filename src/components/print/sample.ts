// The ticket for a test print: made up here, it is not in the database and lets nobody in.
import type { OrderView } from '../../lib/types';

export const SAMPLE = 'sample';
const L = (ru: string, he: string) => ({ ru, he, en: ru });
export const sampleOrder: OrderView = {
  id: SAMPLE, code: 'TEST', token: SAMPLE, lang: 'ru', name: 'Проба', created_at: '2027-01-01T10:00:00Z', status: 'active',
  subtotal: 100, discount: 0, total: 100, promo_code: null, due: 0, can_cancel: false,
  event: {
    id: SAMPLE, slug: SAMPLE, title: L('Пробный билет 58 мм', 'כרטיס לדוגמה 58 מ״מ'), place: L('Зал для проверки', 'אולם לבדיקה'),
    address: L('Улица Примерная 1, Ришон-ле-Цион', 'רחוב הדוגמה 1, ראשון לציון'), starts_at: '2027-01-01T18:00:00Z', ends_at: null, poster: null, poster_small: null,
    status: 'published', map_url: '', pay_note: {},
  },
  tickets: [{
    id: SAMPLE, code: '2M1.TESTTESTTESTTESTTESTTESTTE', short: 'TEST-TEST', n: 1, type_name: L('Партер', 'פרטר'), color: '#fff',
    place: 'row', row: '5', seat: '13', price: 100, amount: 100, paid: true, entered_at: null, status: 'valid',
  }],
};
