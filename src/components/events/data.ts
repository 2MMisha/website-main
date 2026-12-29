// Small helpers shared by the islands of this section (browser-safe).
import { useEffect, useState } from 'preact/hooks';
import { etudeEvents, ownEvents } from '../../lib/api';
import type { EventCard, SalesState } from '../../lib/types';

const DEFAULT_LENGTH = 4 * 3600_000; // when an event has no end time

export const endOf = (e: Pick<EventCard, 'starts_at' | 'ends_at'>) =>
  e.ends_at ? Date.parse(e.ends_at) : Date.parse(e.starts_at) + DEFAULT_LENGTH;

/** The database's state, moved on to "past" by the clock. */
export function stateAt(e: Pick<EventCard, 'starts_at' | 'ends_at' | 'state'>, now: number): SalesState {
  if (e.state === 'cancelled') return 'cancelled';
  return e.state === 'past' || now > endOf(e) ? 'past' : e.state;
}
export const isOver = (e: EventCard, now: number) => e.state === 'past' || now > endOf(e);

/** Only what a card needs, so pages stay small. */
export const toCard = (e: EventCard): EventCard => ({
  source: e.source, id: e.id, slug: e.slug, title: e.title, summary: e.summary, place: e.place, address: e.address,
  starts_at: e.starts_at, ends_at: e.ends_at, poster: e.poster, poster_small: e.poster_small,
  price_from: e.price_from, price_to: e.price_to, state: e.state,
});

/** A clock that starts at the build time (so hydration matches) and then ticks. */
export function useNow(builtAt: number): number {
  const [now, setNow] = useState(builtAt);
  useEffect(() => {
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(id);
  }, []);
  return now;
}

/**
 * The pre-rendered cards, then what the database says now. A source that fails
 * keeps its old cards, and an unchanged answer changes nothing on screen.
 */
export function useCards(initial: EventCard[]): EventCard[] {
  const [cards, setCards] = useState(initial);
  useEffect(() => {
    let alive = true;
    const load = async () => {
      const [own, etude] = await Promise.allSettled([ownEvents(), etudeEvents()]);
      if (!alive) return;
      setCards((old) => {
        const part = (source: '2m' | 'etude', res: PromiseSettledResult<EventCard[] | null>) =>
          res.status === 'fulfilled' && Array.isArray(res.value) ? res.value.map(toCard) : old.filter((c) => c.source === source);
        const next = [...part('2m', own), ...part('etude', etude)].sort((a, b) => a.starts_at.localeCompare(b.starts_at));
        const key = (list: EventCard[]) => JSON.stringify([...list].sort((a, b) => a.id.localeCompare(b.id)).map(toCard));
        return key(next) === key(old) ? old : next;
      });
    };
    load();
    const again = () => document.visibilityState === 'visible' && load();
    document.addEventListener('visibilitychange', again);
    return () => {
      alive = false;
      document.removeEventListener('visibilitychange', again);
    };
  }, []);
  return cards;
}
