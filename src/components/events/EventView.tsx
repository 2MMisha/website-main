import { useEffect, useMemo, useState } from 'preact/hooks';
import { SITE, type Lang } from '../../lib/config';
import { eventBySlug } from '../../lib/api';
import { dateLong, dateTime, dayTime, money, priceRange, timeRange, tr } from '../../lib/format';
import { serverNow } from '../../lib/clock';
import { salePrice, siteEvent } from '../../lib/price';
import type { EventFull } from '../../lib/types';
import { eventsText } from '../../i18n/events';
import { Poster } from './Cards';
import { stateAt, useNow } from './data';
import { calendarFile, mapLink } from './meta';
import OrderPanel from './OrderPanel';
import { offText, openSales, Price, saleTerms } from './sale';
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

/** hh:mm:ss to the end of a sale. A screen reader reads it only when asked (role="timer"). */
function Countdown({ end, from }: { end: number; from: number }) {
  const [now, setNow] = useState(from); // the server's time first, so hydration matches
  useEffect(() => {
    setNow(serverNow());
    const id = setInterval(() => setNow(serverNow()), 1000);
    return () => clearInterval(id);
  }, []);
  const s = Math.max(0, Math.ceil((end - now) / 1000));
  return <span class="ev-count" role="timer">{[s / 3600, (s / 60) % 60, s % 60].map((n) => String(Math.floor(n)).padStart(2, '0')).join(':')}</span>;
}

export default function EventView({ lang, initial, builtAt }: { lang: Lang; initial: EventFull; builtAt: number }) {
  const t = eventsText[lang];
  const [answer, setEvent] = useState<EventFull | null>(initial);
  const [ordering, setOrdering] = useState(false);
  const [copied, setCopied] = useState(false);
  const now = useNow(builtAt, [...(answer?.sales ?? []).map((s) => s.ends_at), ...(answer?.types ?? []).flatMap((x) => x.later?.map((l) => l.at) ?? [])]);
  const event = useMemo(() => answer && siteEvent(answer, now), [answer, now]);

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
  // A sale ran out or a new price started: the prices here switch by themselves; ask what is on now.
  const past = (at: string | null) => !!at && Date.parse(at) <= now;
  const ended = (answer?.sales?.filter((s) => past(s.ends_at)).length ?? 0) + (answer?.types.flatMap((x) => x.later ?? []).filter((l) => past(l.at)).length ?? 0);
  useEffect(() => {
    if (ended) reload();
  }, [ended]);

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
  const sales = state === 'open' ? openSales(event, now) : [];
  const saleOf = (type: { id: string; price: number }) => (state === 'open' ? salePrice(type, event.sales, now) : null);
  // With sales or a price that has just started the numbers are counted here, so they stay right.
  const counted = (!!event.sales?.length || event !== answer) && event.types.length > 0;
  const current = counted ? event.types.map((x) => saleOf(x)?.price ?? x.price) : [];
  const prices = counted ? { price_from: Math.min(...current), price_to: Math.max(...current) } : event;
  const fullFrom = counted ? Math.min(...event.types.map((x) => x.price)) : 0;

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
        {prices.price_to ? t.order : t.getFree}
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
            {sales.length > 0 && (
              <ul class="ev-sales">
                {sales.map((s) => {
                  const end = s.ends_at ? Date.parse(s.ends_at) : 0;
                  return (
                    <li key={s.id}>
                      <p class="ev-sale-head">
                        <b class="ev-off">{offText(s, t)}</b> <span dir="auto">{tr(s.name, lang) || t.saleWord}</span>
                      </p>
                      <p class="ev-sale-terms">{saleTerms(s, event.types, lang, s.ends_at ? dateTime(s.ends_at, lang) : '').join(' · ')}</p>
                      {end > 0 && end - now < 24 * 3600_000 && (
                        <p class="ev-sale-clock">
                          {t.saleEndsIn} <Countdown end={end} from={builtAt} />
                        </p>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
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
                          <span dir="auto">
                            {tr(type.name, lang)}
                            {(state === 'open' || state === 'closed') && type.later?.filter((l) => l.desk || state === 'open').map((l) => {
                              const sum = l.price ? money(l.price) : t.free;
                              const date = l.at ? dayTime(l.at, lang) : '';
                              return <small class="ev-later" key={`${l.at}${l.desk}`}>{!l.desk ? t.priceFrom(date, sum) : date ? t.atDoorFrom(date, sum) : t.atDoor(sum)}</small>;
                            })}
                          </span>
                          {state === 'open' && type.left !== null && type.left <= 10 && (
                            <em>{type.left > 0 ? t.left(type.left) : t.none}</em>
                          )}
                          <b><Price was={type.price} value={saleOf(type)?.price ?? type.price} lang={lang} /></b>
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
              <b>
                {counted && fullFrom > prices.price_from && (
                  <>
                    <span class="ev-sr">{t.priceWas} </span>
                    <s>{money(fullFrom)}</s> <span class="ev-sr">{t.priceNow} </span>
                  </>
                )}
                {priceRange(prices, lang)}
              </b>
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
