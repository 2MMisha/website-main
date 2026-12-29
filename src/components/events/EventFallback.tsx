// On the 404 page: an event made after the last build still opens by its address.
import { useEffect, useState } from 'preact/hooks';
import { eventBySlug } from '../../lib/api';
import type { Lang } from '../../lib/config';
import { tr } from '../../lib/format';
import type { EventFull } from '../../lib/types';
import EventView from './EventView';
import './events.css';

/** This page is built in English: take the menu, the ticker and the footer of the right language from the gallery page. */
async function dress(lang: Lang, slug: string) {
  const page = new DOMParser().parseFromString(await (await fetch(`/${lang}/events/`)).text(), 'text/html');
  for (const sel of ['.site-header .nav-links', '.site-header .lang-switch', '.site-header .mobile-panel', '.marquee', '.site-footer']) {
    const from = page.querySelector(sel);
    const to = document.querySelector(sel);
    if (from && to) to.innerHTML = from.innerHTML;
  }
  for (const a of document.querySelectorAll<HTMLAnchorElement>('.site-header .lang-switch a')) a.href = `${a.getAttribute('href')}${encodeURIComponent(slug)}/`;
}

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
        void dress(lang, slug!).catch(() => {});
      })
      .catch(() => {});
  }, []);
  return found ? <EventView lang={found.lang} initial={found.event} builtAt={Date.now()} /> : null;
}
