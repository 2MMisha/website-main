# 2mmedia.co events, tickets and admin

Static Astro site on GitHub Pages + Supabase project `nzcrrizkbvyettkvzxfv` (free plan).
The browser talks to Supabase directly; every right is enforced in the database
(`supabase/migrations`), never only in a page. This repo is **public**: no secrets, no
customer data, no PINs in it, ever.

## Contract
`src/lib/types.ts` = shapes, `src/lib/api.ts` = every call. Pages use nothing else.

## Rules the owner set
- Payment is by hand (cash, Bit, transfer, card). Admin, cashier and controller can all take it.
- An unpaid order still gets tickets with a QR and holds its places with no time limit.
- One ticket (own QR, own PDF) per place; all carry the buyer's name.
- **One entry per ticket.** A second scan is refused. Only an admin can reset a mistaken scan.
- The buyer gives name, phone, email, teudat zeut (or passport). Only a keyed hash and the last 4
  characters are stored; nobody can see the full number. Lost tickets: phone + that number.
- The buyer can cancel an unpaid order until the event starts; a paid one only an admin can.
- Up to `max_per_order` (10) tickets in one order; at most 3 unpaid orders per phone and event.
- Halls are saved apart from events, each with several layouts. An event keeps its own copy of the
  plan, so editing a hall never touches sold tickets.
- Promo codes: percent or shekels, for one event or all, limit, expiry, batches of one-time codes.
- Admin: email + password. Cashier, controller: phone + 6-digit PIN at `/staff/` (5 wrong = 15 min lock).
- Event texts are typed by hand in RU / EN / HE; an empty language falls back to a filled one.
- ETUDE events with open sign-up appear in the same gallery; their button opens ETUDE's own form.

## Design
Keep the site's look: tokens and classes in `public/assets/css/style.css` (black `--black`, bone
`--bone`, signal yellow `--yellow`, square corners, Montserrat 900 upper-case headings, JetBrains Mono
for labels). The one memorable thing in this section is **the ticket**: a bone-coloured stub with a
perforated edge (round notches) used for the order summary, the buyer's tickets and the PDF.
Everything around it stays quiet. Hebrew is right-to-left: use logical CSS (`margin-inline-start`),
never left/right. Phones first: most visitors come from WhatsApp. Tap targets 44px+, visible focus,
labels on every field, errors in plain words next to the field. Prices as `120 ₪`.
Times always in Asia/Jerusalem, 24-hour.

## Files
| Area | Files |
|---|---|
| Public pages, layout, texts | `src/layouts`, `src/pages/[lang]`, `src/i18n`, `src/components/site` |
| Gallery, event page, ordering, my tickets | `src/components/events`, `src/pages/[lang]/events`, `src/pages/[lang]/tickets` |
| Hall plan: geometry, drawing, editor | `src/lib/plan.ts`, `src/components/plan` |
| Admin | `src/pages/admin`, `src/components/admin` |
| Door staff | `src/pages/staff`, `src/components/staff` |
| Database | `supabase/migrations`, `tests/db.test.mjs` |
| Edge function `app` (PDF, mail, staff sign-in, rebuild) | `supabase/functions/app` |
