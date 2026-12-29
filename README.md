# 2M Media — website

The site of 2M Media at **2mmedia.co**: a multilingual (EN / RU / HE) Astro 7 static site with an
events and tickets system on top of Supabase. Hosted on GitHub Pages.

This repository is **public**: no secrets, no customer data, no PINs in it.

## Work on it

Needs Node 22.12 or newer.

```sh
npm ci
npm run dev      # local site with live reload
npm run build    # the finished site in dist/
npm run preview  # look at dist/
npm run check    # type check
npm test         # tests
```

## Where things are

- Texts of the public pages: `src/i18n/site.json`, one block per language. A change there changes
  every page that uses the text.
- Shared head, header, marquee and footer: `src/layouts/Base.astro`, `src/components/site/`.
- Pages: `src/pages/`. `[lang]/about.astro` becomes `/ru/about.html`; `index.astro` becomes `/ru/`.
  `/` sends the visitor to the browser's language (English otherwise).
- Styles, scripts, images: `public/assets/`. The domain is in `public/CNAME`.
- Events, tickets, admin and door staff: see [docs/events.md](docs/events.md). Event texts are typed
  in the admin, not in this repository.

## Deploying

GitHub Actions (`.github/workflows/deploy.yml`) builds and publishes on every push to `main`, once an
hour (so event pages and the sitemap follow the database) and by hand from the Actions tab.

In the repository: **Settings → Pages → Source** must be **GitHub Actions** (not "Deploy from a
branch"). The custom domain 2mmedia.co is set there; its DNS records point at GitHub Pages (see
GitHub's guide on custom domains).

## Still needs your input

- **Photos**: the images on the About and product pages are one placeholder
  (`public/assets/img/placeholder.jpeg`) captioned "Placeholder image". Replace them in
  `src/components/site/Gallery.astro` when real photography is ready.
- **About page**: the story text is still "Your story will be here." (`aboutStory` in `site.json`).
- **Translations**: RU and HE copy is a solid working translation, not professionally certified;
  worth a native-speaker pass, especially for the service descriptions.
- **Coming Soon product**: has no name or link yet (`src/pages/[lang]/products/coming-soon.astro`,
  `src/components/site/products.ts`).
- **Formsubmit**: the contact form (`src/pages/[lang]/contact.astro`) posts to formsubmit.co. The
  first submission triggers a confirmation email from Formsubmit to activate it; check that inbox
  after the first test.
