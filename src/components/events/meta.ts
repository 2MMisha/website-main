// Page description, structured data, calendar file and map link of one event.
import { SITE, type Lang } from '../../lib/config';
import { dateTime, tr } from '../../lib/format';
import type { EventFull } from '../../lib/types';

const plain = (s: string) => s.replace(/\s+/g, ' ').trim();

export function eventDescription(e: EventFull, lang: Lang): string {
  const text = plain(tr(e.summary, lang) || tr(e.description, lang));
  const facts = [dateTime(e.starts_at, lang), tr(e.place, lang)].filter(Boolean).join(', ');
  return `${facts}. ${text}`.slice(0, 200);
}

export const placeLine = (e: EventFull, lang: Lang) => [tr(e.place, lang), tr(e.address, lang)].filter(Boolean).join(', ');

export function mapLink(e: EventFull, lang: Lang): string {
  if (/^https?:\/\//i.test(e.map_url)) return e.map_url;
  const q = placeLine(e, lang);
  return q ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(q)}` : '';
}

export function eventJsonLd(e: EventFull, lang: Lang, url: string): object {
  const name = tr(e.title, lang);
  return {
    '@context': 'https://schema.org',
    '@type': 'Event',
    name,
    startDate: e.starts_at,
    ...(e.ends_at ? { endDate: e.ends_at } : {}),
    eventStatus: `https://schema.org/${e.state === 'cancelled' ? 'EventCancelled' : 'EventScheduled'}`,
    eventAttendanceMode: 'https://schema.org/OfflineEventAttendanceMode',
    location: { '@type': 'Place', name: tr(e.place, lang) || name, address: tr(e.address, lang) || tr(e.place, lang) },
    ...(e.poster ? { image: [e.poster] } : {}),
    description: eventDescription(e, lang),
    offers: {
      '@type': 'AggregateOffer',
      lowPrice: e.price_from,
      highPrice: e.price_to,
      priceCurrency: 'ILS',
      availability: `https://schema.org/${e.state === 'open' ? 'InStock' : 'SoldOut'}`,
      url,
    },
    organizer: { '@type': 'Organization', name: e.source === 'etude' ? 'ETUDE Dance School' : '2M Media', url: SITE },
  };
}

export function calendarFile(e: EventFull, lang: Lang, url: string): string {
  const stamp = (ms: number) => new Date(ms).toISOString().replace(/[-:]|\.\d{3}/g, '');
  const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n').replace(/([;,])/g, '\\$1');
  // Lines are folded at 75 bytes; 36 characters stay under that in any of our scripts.
  const fold = (line: string) => (Array.from(line).join('').match(/.{1,36}/gu) ?? ['']).join('\r\n ');
  const start = Date.parse(e.starts_at);
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//2M Media//Events//EN',
    'BEGIN:VEVENT',
    `UID:${e.id}@2mmedia.co`,
    `DTSTAMP:${stamp(Date.now())}`,
    `DTSTART:${stamp(start)}`,
    `DTEND:${stamp(e.ends_at ? Date.parse(e.ends_at) : start + 2 * 3600_000)}`,
    `SUMMARY:${esc(tr(e.title, lang))}`,
    `LOCATION:${esc(placeLine(e, lang))}`,
    `URL:${url}`,
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ].map(fold).join('\r\n').replace(/\r\n \r\n/g, '\r\n');
}
