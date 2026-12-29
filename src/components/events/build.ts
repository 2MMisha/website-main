// Build time only: the events the static pages are made from.
// EVENTS_FIXTURES=1 reads tests/fixtures/events.json instead of the databases.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { etudeEvents, eventBySlug, ownEvents } from '../../lib/api';
import type { EventCard, EventFull } from '../../lib/types';
import { toCard } from './data';

const fixtures = (): EventFull[] | null =>
  process.env.EVENTS_FIXTURES === '1'
    ? (JSON.parse(readFileSync(resolve(process.cwd(), 'tests/fixtures/events.json'), 'utf8')) as EventFull[])
    : null;

const fail = (what: string, error: unknown) =>
  new Error(
    `Events could not be loaded from the database (${what}). The build stops so that the site is not published without them. ` +
      `Cause: ${error instanceof Error ? error.message : String(error)}`,
  );

let cards: Promise<EventCard[]> | undefined;
/** Every event of both sources. Own events must load; ETUDE's are optional. */
export function buildCards(): Promise<EventCard[]> {
  return (cards ??= (async () => {
    const fx = fixtures();
    if (fx) return fx.map(toCard).sort((a, b) => a.starts_at.localeCompare(b.starts_at));
    const [own, etude] = await Promise.all([
      ownEvents().catch((e) => {
        throw fail('public_events', e);
      }),
      etudeEvents().catch((e) => {
        console.warn(`[events] ETUDE events are left out of this build: ${e instanceof Error ? e.message : e}`);
        return [] as EventFull[];
      }),
    ]);
    if (!Array.isArray(own)) throw fail('public_events', 'the answer is not a list');
    return [...own, ...etude].map(toCard).sort((a, b) => a.starts_at.localeCompare(b.starts_at));
  })());
}

const full = new Map<string, Promise<EventFull>>();
export function buildEvent(slug: string): Promise<EventFull> {
  let p = full.get(slug);
  if (!p) {
    p = (async () => {
      const fx = fixtures();
      const event = fx ? fx.find((e) => e.slug === slug) : await eventBySlug(slug).catch((e) => { throw fail(`public_event ${slug}`, e); });
      if (!event) throw fail(`public_event ${slug}`, 'no such event');
      return event;
    })();
    full.set(slug, p);
  }
  return p;
}
