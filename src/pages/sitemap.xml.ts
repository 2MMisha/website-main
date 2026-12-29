// Every public page with its three language versions, plus one entry per event.
import type { APIRoute } from 'astro';
import { allEvents } from '../lib/api';
import { LANGS, SITE } from '../lib/config';

const PAGES = [
  '',
  'about.html',
  'contact.html',
  'products/rising-star-manager.html',
  'products/2m-photo.html',
  'products/coming-soon.html',
  'events/',
];

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const entries = (path: string) =>
  LANGS.map((lang) => {
    const url = (l: string) => esc(`${SITE}/${l}/${path}`);
    const alternates = [...LANGS.map((l) => [l, url(l)]), ['x-default', url('en')]]
      .map(([l, href]) => `  <xhtml:link rel="alternate" hreflang="${l}" href="${href}"/>`)
      .join('\n');
    return `<url><loc>${url(lang)}</loc>\n${alternates}\n</url>`;
  }).join('\n');

export const GET: APIRoute = async () => {
  // A database that can't be reached must not break the build.
  const events = await allEvents().catch((err) => {
    console.warn('sitemap: events left out:', String(err));
    return [];
  });
  const paths = [...PAGES, ...events.map((e) => `events/${encodeURIComponent(e.slug)}/`)];
  const body = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"
        xmlns:xhtml="http://www.w3.org/1999/xhtml">
${paths.map(entries).join('\n')}
</urlset>
`;
  return new Response(body, { headers: { 'Content-Type': 'application/xml' } });
};
