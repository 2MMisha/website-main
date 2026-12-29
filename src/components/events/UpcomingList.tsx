import type { Lang } from '../../lib/config';
import type { EventCard } from '../../lib/types';
import { eventsText } from '../../i18n/events';
import { CardGrid } from './Cards';
import { isOver, useCards, useNow } from './data';
import './events.css';

export default function UpcomingList({ lang, initial, builtAt }: { lang: Lang; initial: EventCard[]; builtAt: number }) {
  const t = eventsText[lang];
  const cards = useCards(initial);
  const now = useNow(builtAt, cards.map((c) => c.sale?.ends_at));
  const next = cards.filter((c) => !isOver(c, now) && c.state !== 'cancelled').slice(0, 3);
  if (!next.length) return null;
  return (
    <section class="ev ev-home">
      <div class="wrap">
        <div class="section-head">
          <h2>{t.homeHeading}</h2>
          <a class="btn outline ev-btn" href={`/${lang}/events/`}>{t.allEvents}</a>
        </div>
        <CardGrid cards={next} lang={lang} now={now} />
      </div>
    </section>
  );
}
