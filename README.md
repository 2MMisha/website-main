# 2M Media — website

Static, multilingual (EN / RU / HE) site for 2M Media, built for GitHub Pages.

## Deploying

1. Create a new GitHub repo (e.g. `2mmedia-site`) and push everything in this folder to it (commit `index.html`, `CNAME`, `robots.txt`, `sitemap.xml`, `en/`, `ru/`, `he/`, `assets/` at the repo root).
2. In the repo: **Settings → Pages** → set source to the branch you pushed (usually `main`) and folder `/ (root)`.
3. Custom domain: it's already wired for **2mmedia.co** via the `CNAME` file. In your domain's DNS settings, add:
   - Either an `A` record pointing `@` to GitHub Pages' IPs (185.199.108.153, .109.153, .110.153, .111.153), or a `CNAME` record for `www` pointing to `<yourusername>.github.io`.
   - See GitHub's official guide: Settings → Pages → "custom domain" section will show the exact records needed once you type in 2mmedia.co.
4. Once DNS propagates, GitHub will auto-issue an HTTPS certificate for the domain.

## Structure

- `/index.html` — detects browser language (en/ru/he) and redirects; falls back to English.
- `/en/`, `/ru/`, `/he/` — full page sets per language (home, about, contact, products/).
- `/assets/` — shared CSS, JS.
- `sitemap.xml`, `robots.txt` — SEO.

## Still needs your input before launch

- **Logo**: currently a text "2M Media" wordmark. Swap in your real logo file when ready (update the `.logo` markup in each page, or better, extract it into a shared include if you add a build step).
- **Photos**: all images are free placeholder photos from Lorem Picsum (picsum.photos), captioned as such. Swap in real photography whenever you have it — just replace the `<img src>` and drop the caption.
- **Translations**: RU and HE copy is a solid working translation, not professional/certified — worth a native-speaker pass before launch, especially for the RU/HE service descriptions.
- **Coming Soon product**: has no name or link yet — update `products/coming-soon.html` in each language folder once decided.
- **Formsubmit**: the contact form posts to `https://formsubmit.co/2mmedia.il@gmail.com`. The first submission will trigger a confirmation email from Formsubmit to activate it — check that inbox after your first test submission.
