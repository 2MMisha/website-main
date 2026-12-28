// On the 404 page: an event made after the last build still opens by its address.
import { useEffect, useState } from 'preact/hooks';
import { eventBySlug } from '../../lib/api';
import type { Lang } from '../../lib/config';
import { tr } from '../../lib/format';
import type { EventFull } from '../../lib/types';
import EventView from './EventView';
import './events.css';

export default function EventFallback() {
  const [found, setFound] = useState<{ lang: Lang; event: EventFull } | null>(null);
  useEffect(() => {
    const match = location.pathname.match(/^\/(en|ru|he)\/events\/([^/]+)\/?$/);
    if (!match) return;
    const lang = match[1] as Lang;
    let slug = match[2];
    try {
      slug = decodeURIComponent(slug);
    } catch {
      return;
    }
    eventBySlug(slug)
      .then((event) => {
        if (!event) return;
        const hidden = document.getElementById('nf');
        if (hidden) hidden.hidden = true;
        if (hidden) hidden.style.display = 'none';
        document.title = `${tr(event.title, lang)} | 2M Media`;
        document.documentElement.lang = lang;
        document.documentElement.dir = lang === 'he' ? 'rtl' : 'ltr';
        setFound({ lang, event });
      })
      .catch(() => {});
  }, []);
  return found ? <EventView lang={found.lang} initial={found.event} builtAt={Date.now()} /> : null;
}
