import { useEffect, useState } from 'preact/hooks';
import { SITE, type Lang } from '../../lib/config';
import { eventBySlug } from '../../lib/api';
import { dateLong, money, priceRange, timeRange, tr } from '../../lib/format';
import type { EventFull } from '../../lib/types';
import { eventsText } from '../../i18n/events';
import { Poster } from './Cards';
import { stateAt, useNow } from './data';
import { calendarFile, mapLink } from './meta';
import OrderPanel from './OrderPanel';
import './events.css';

/** Plain text with safe links: nothing from the database is ever read as HTML. */
function RichText({ text }: { text: string }) {
  return (
    <div class="ev-text" dir="auto">
      {text.split(/(https?:\/\/[^\s<>"]+[^\s<>".,;:!?)\]])/g).map((piece, i) =>
        i % 2 ? (
          <a href={piece} target="_blank" rel="noopener noreferrer nofollow" dir="ltr">{piece}</a>
        ) : (
          piece
        ),
      )}
    </div>
  );
}

export default function EventView({ lang, initial, builtAt }: { lang: Lang; initial: EventFull; builtAt: number }) {
  const t = eventsText[lang];
  const [event, setEvent] = useState<EventFull | null>(initial);
  const [ordering, setOrdering] = useState(false);
  const [copied, setCopied] = useState(false);
  const now = useNow(builtAt);

  /** Fresh data from the database; on failure the page keeps what it has. */
  const reload = async (): Promise<EventFull | null> => {
    try {
      const fresh = await eventBySlug(initial.slug);
      if (fresh) setEvent(fresh);
      // ETUDE's feed forgets old events; our own vanish only when unpublished.
      else if (initial.source === '2m') setEvent(null);
      return fresh;
    } catch {
      return null;
    }
  };
  useEffect(() => {
    reload();
    const again = () => document.visibilityState === 'visible' && reload();
    document.addEventListener('visibilitychange', again);
    return () => document.removeEventListener('visibilitychange', again);
  }, []);

  const state = event ? stateAt(event, now) : 'closed';

  // #order in the address opens the order; the back button closes it.
  useEffect(() => {
    const sync = () => setOrdering(location.hash === '#order');
    sync();
    addEventListener('hashchange', sync);
    addEventListener('popstate', sync);
    return () => {
      removeEventListener('hashchange', sync);
      removeEventListener('popstate', sync);
    };
  }, []);
  const openOrder = () => {
    if (location.hash !== '#order') history.pushState({ evOrder: true }, '', '#order');
    setOrdering(true);
  };
  const closeOrder = () => {
    setOrdering(false);
    if (history.state?.evOrder) history.back();
    else history.replaceState(null, '', location.pathname + location.search);
  };

  if (!event)
    return (
      <main class="ev">
        <div class="wrap ev-empty">
          <h1 class="ev-h2">{t.notFound}</h1>
          <a class="btn ev-btn" href={`/${lang}/events/`}>{t.allEvents}</a>
        </div>
      </main>
    );

  const title = tr(event.title, lang);
  const place = tr(event.place, lang);
  const address = tr(event.address, lang);
  const description = tr(event.description, lang) || tr(event.summary, lang);
  const map = mapLink(event, lang);
  const url = () => `${SITE}/${lang}/events/${event.slug}/`;

  const addToCalendar = () => {
    const href = URL.createObjectURL(new Blob([calendarFile(event, lang, url())], { type: 'text/calendar;charset=utf-8' }));
    const a = Object.assign(document.createElement('a'), { href, download: `${event.slug}.ics` });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(href), 10_000);
  };
  const share = async () => {
    try {
      if (navigator.share) await navigator.share({ title, url: url() });
      else {
        await navigator.clipboard.writeText(url());
        setCopied(true);
        setTimeout(() => setCopied(false), 3000);
      }
    } catch {
      /* the person closed the share sheet */
    }
  };

  const action =
    state !== 'open' ? null : event.source === 'etude' ? (
      <a class="btn big ev-btn ev-cta" href={event.signup_url ?? '#'} target="_blank" rel="noopener">{t.etudeButton}</a>
    ) : (
      <button type="button" class="btn big ev-btn ev-cta" onClick={openOrder}>
        {event.price_to ? t.order : t.getFree}
      </button>
    );

  return (
    <main class="ev ev-page">
      <div class="wrap">
        <a class="ev-back" href={`/${lang}/events/`}>{t.back}</a>
        <article class="ev-event">
          <div class="ev-event-poster">
            <Poster event={event} lang={lang} large />
          </div>
          <div class="ev-event-main">
            <h1 class="ev-title" dir="auto">{title}</h1>
            {state !== 'open' && <p class="ev-notice">{t.stateLong[state]}</p>}
            <dl class="ev-facts">
              <div>
                <dt>{t.when}</dt>
                <dd>{dateLong(event.starts_at, lang)}</dd>
              </div>
              <div>
                <dt>{t.time}</dt>
                <dd>{timeRange(event.starts_at, event.ends_at)}</dd>
              </div>
              {(place || address) && (
                <div>
                  <dt>{t.where}</dt>
                  <dd>
                    <span dir="auto">{place}</span>
                    {address && <span class="ev-dim" dir="auto">{address}</span>}
                    {map && <a class="ev-link" href={map} target="_blank" rel="noopener">{t.map}</a>}
                  </dd>
                </div>
              )}
              <div>
                <dt>{t.price}</dt>
                <dd>
                  {event.types.length ? (
                    <ul class="ev-prices">
                      {event.types.map((type) => (
                        <li key={type.id}>
                          <span class="ev-swatch" style={{ background: type.color }} />
                          <span dir="auto">{tr(type.name, lang)}</span>
                          {state === 'open' && type.left !== null && type.left <= 10 && (
                            <em>{type.left > 0 ? t.left(type.left) : t.none}</em>
                          )}
                          <b>{type.price ? money(type.price) : t.free}</b>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    priceRange(event, lang)
                  )}
                </dd>
              </div>
            </dl>
            <div class="ev-tools">
              {state !== 'past' && state !== 'cancelled' && (
                <button type="button" class="ev-tool" onClick={addToCalendar}>{t.calendar}</button>
              )}
              <button type="button" class="ev-tool" onClick={share}>{t.share}</button>
              <span class="ev-dim" role="status">{copied ? t.copied : ''}</span>
            </div>
            {description && (
              <>
                <h2 class="ev-h3">{t.about}</h2>
                <RichText text={description} />
              </>
            )}
          </div>
        </article>
      </div>
      {action && (
        <div class="ev-bar">
          <div class="wrap">
            <div class="ev-bar-info">
              <b>{priceRange(event, lang)}</b>
              <span>{event.source === 'etude' ? t.etudeNote : dateLong(event.starts_at, lang)}</span>
            </div>
            {action}
          </div>
        </div>
      )}
      {event.source === '2m' && (
        <OrderPanel lang={lang} event={event} open={ordering} onClose={closeOrder} reload={reload} />
      )}
    </main>
  );
}
