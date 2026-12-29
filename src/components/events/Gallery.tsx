import type { Lang } from '../../lib/config';
import { waLink } from '../../lib/format';
import { WHATSAPP } from '../../lib/config';
import type { EventCard } from '../../lib/types';
import { eventsText } from '../../i18n/events';
import { CardGrid } from './Cards';
import { isOver, useCards, useNow } from './data';
import './events.css';

export default function Gallery({ lang, initial, builtAt }: { lang: Lang; initial: EventCard[]; builtAt: number }) {
  const t = eventsText[lang];
  const cards = useCards(initial);
  const now = useNow(builtAt, cards.map((c) => c.sale?.ends_at));
  const upcoming = cards.filter((c) => !isOver(c, now));
  const past = cards.filter((c) => isOver(c, now)).reverse();
  return (
    <main class="ev">
      <div class="wrap">
        <header class="ev-head">
          <div>
            <h1 class="ev-h1">{t.heading}</h1>
            <p>{t.lede}</p>
          </div>
          <a class="btn outline ev-btn" href={`/${lang}/tickets/`}>{t.myTickets}</a>
        </header>
        {upcoming.length ? (
          <>
            <h2 class="ev-sr">{t.upcoming}</h2>
            <CardGrid cards={upcoming} lang={lang} now={now} />
          </>
        ) : (
          <div class="ev-empty">
            <h2 class="ev-h2">{t.emptyTitle}</h2>
            <p>{t.emptyText}</p>
            <a class="btn ev-btn" href={waLink(WHATSAPP, t.emptyWa)} target="_blank" rel="noopener">{t.emptyButton}</a>
          </div>
        )}
        {past.length > 0 && (
          <div class="ev-past">
            <h2 class="ev-h2">{t.past}</h2>
            <CardGrid cards={past} lang={lang} now={now} past />
          </div>
        )}
      </div>
    </main>
  );
}
