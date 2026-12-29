import type { Lang } from '../../lib/config';
import { dateLong, dateShort, priceRange, timeRange, tr } from '../../lib/format';
import type { EventCard, SalesState } from '../../lib/types';
import { eventsText } from '../../i18n/events';
import { stateAt } from './data';

const part = (iso: string, lang: Lang, options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat({ en: 'en-GB', ru: 'ru-RU', he: 'he-IL' }[lang], { timeZone: 'Asia/Jerusalem', ...options }).format(new Date(iso));

/** A poster, or a typographic one made of the date and title. The frame never crops. */
export function Poster({ event, lang, large }: { event: Pick<EventCard, 'id' | 'title' | 'starts_at' | 'poster' | 'poster_small'>; lang: Lang; large?: boolean }) {
  const src = large ? event.poster ?? event.poster_small : event.poster_small ?? event.poster;
  if (src)
    return (
      <span class="ev-frame">
        <img src={src} alt="" loading={large ? 'eager' : 'lazy'} decoding="async" />
      </span>
    );
  const tone = [...event.id].reduce((n, c) => n + c.charCodeAt(0), 0) % 2 ? 'ev-type-bone' : 'ev-type-yellow';
  // Long words get smaller letters instead of being broken in two.
  const longest = Math.max(...tr(event.title, lang).split(/[\s-]+/).map((w) => w.length));
  return (
    <span class={`ev-frame ev-type ${tone}`} aria-hidden="true">
      <span class="ev-type-day">{part(event.starts_at, lang, { day: 'numeric' })}</span>
      <span class="ev-type-month">{part(event.starts_at, lang, { day: 'numeric', month: 'long' }).replace(lang === 'he' ? /^\d+\s*ב?/ : /^\d+\s*/, '')}</span>
      <span class="ev-type-title" dir="auto" style={{ fontSize: `${Math.min(10, 108 / longest).toFixed(1)}cqw` }}>{tr(event.title, lang)}</span>
    </span>
  );
}

export function PosterCard({ card, lang, state, level = 3 }: { card: EventCard; lang: Lang; state: SalesState; level?: 2 | 3 }) {
  const t = eventsText[lang];
  const Heading = `h${level}` as 'h3';
  const summary = tr(card.summary, lang);
  const place = tr(card.place, lang);
  return (
    <a class={`ev-card ev-is-${state}`} href={`/${lang}/events/${card.slug}/`}>
      <Poster event={card} lang={lang} />
      {state !== 'open' && <span class="ev-flag">{t.state[state]}</span>}
      <span class="ev-card-body">
        <Heading class="ev-card-title" dir="auto">{tr(card.title, lang)}</Heading>
        {summary && <span class="ev-card-summary" dir="auto">{summary}</span>}
        <span class="ev-card-when">
          <span>{state === 'past' ? dateLong(card.starts_at, lang) : dateShort(card.starts_at, lang)}</span>
          <span>{timeRange(card.starts_at, card.ends_at)}</span>
        </span>
        {place && <span class="ev-card-place" dir="auto">{place}</span>}
        {state !== 'past' && state !== 'cancelled' && <span class="ev-card-price">{priceRange(card, lang)}</span>}
      </span>
    </a>
  );
}

export function CardGrid({ cards, lang, now, past }: { cards: EventCard[]; lang: Lang; now: number; past?: boolean }) {
  return (
    <ul class={past ? 'ev-grid ev-grid-past' : 'ev-grid'}>
      {cards.map((c) => (
        <li key={c.id}>
          <PosterCard card={c} lang={lang} state={stateAt(c, now)} />
        </li>
      ))}
    </ul>
  );
}
