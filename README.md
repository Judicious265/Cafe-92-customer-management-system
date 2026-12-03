# Cafe 92 platform

Next.js (App Router) + TypeScript + Tailwind v4 + Supabase. Built phase by phase.

## Setup

1. `npm install`
2. Copy `.env.example` to `.env.local` and fill in your Supabase keys.
3. In the Supabase SQL editor, run in order:
   - `supabase/migrations/001_cafe92_schema.sql`
   - `supabase/migrations/002_rls_completion.sql`
   - `supabase/migrations/003_seed_rbac.sql`
   - `supabase/migrations/004_public_content.sql` (public views, testimonials, `public-media` storage bucket)
   - `supabase/migrations/005_customer_auth.sql` (sessions, SMS codes, rate limiter, function lockdown)
4. `npm run dev`, then open http://localhost:3000 and http://localhost:3000/design

## Structure

- `src/app` routes (customer site now; `/staff` and `/admin` areas arrive in later phases)
- `src/components/ui` design-system primitives (shadcn-style: cva + Radix Slot)
- `src/lib/supabase` browser, server (RLS) and admin (service role, server-only) clients
- `src/lib/theme.ts` admin-configurable brand colours, validated before injection
- `supabase/migrations` database schema, RLS and RBAC seed

## Public site (Phase 4)

- `/` homepage: admin-managed hero slider (`promotional_banners`), featured items, offers, testimonials, hours and contact. Sections with no data are hidden; nothing is hardcoded.
- `/menu` digital menu with search, category filter, availability filter, customisation options, and the under-18 alcohol notice.
- The menu is never cached: it is read fresh on every request and streams in behind Suspense, so availability changes reach customers immediately.
- Content to add in Supabase to see the site populated: `restaurant_settings` keys `restaurant_info`, `contact_info`, `operating_hours` (e.g. `{"Mon-Sun":"07:00 - 23:00"}`), `social_links`, `theme`; rows in `menu_categories`, `menu_items`, `promotional_banners`; featured guest comments via `customer_feedback.is_featured` + `testimonial_name`. An admin UI for all of this arrives in Phase 11.
- Upload photos to the `public-media` bucket and paste the public URL into `image_url`.

## Customer accounts (Phase 5)

Pages: `/register`, `/login`, `/recover` (SMS reset), `/account` (order history, profile, phone verification, change PIN/password or number).

- **Credentials:** a 6 to 8 digit PIN or a password of 8+ characters, hashed with Argon2id. No email is ever collected.
- **Sessions:** random 256-bit token in an HttpOnly, Secure, SameSite=Lax cookie (`__Host-` prefix in production). Only an HMAC of the token is stored, so sessions can be revoked instantly (logout, reset, change of PIN).
- **Brute-force protection:** per-IP and per-nickname rate limits (atomic, in Postgres), account lockout after 5 wrong attempts for 15 minutes, and an equal-cost check for unknown nicknames.
- **Recovery:** nickname + verified phone, then a 6-digit SMS code (10 minutes, 5 tries, single use). The first step answers identically whether or not the account exists. A reset signs out every device.
- **Phone verification** is required before a number can be used for recovery, so nobody can take over an account by registering someone else's number.
- `/account` has a cookie check in `src/proxy.ts` (fast redirect) and a real database check in the page itself.

### SMS (Africa's Talking)

Set `AT_USERNAME`, `AT_API_KEY` (and optionally `AT_SENDER_ID`). Use username `sandbox` while testing.
Without credentials: in development the code is printed to the server console; in production verification and recovery show a clear "SMS is not set up" message instead of sending anything.
The request format follows Africa's Talking's classic `/version1/messaging` API. It has been tested against a stand-in only; send one real message in their sandbox before launch, and use `AT_BASE_URL` if their endpoint differs.

## Testing

- `npm test` unit tests for phone, validation, tokens and the SMS client.
- `npm run db:check` runs all migrations on a real Postgres engine (PGlite) and asserts the constraints, order numbering, status rules and row-level security.
- `npm run test:e2e` drives every account flow in a real browser against stand-ins for Supabase and the SMS gateway (needs `npm i -D playwright && npx playwright install chromium`).

## Notes

- Brand colours default to the Cafe 92 logo palette and are overridable via `restaurant_settings.theme`.
- Fonts (Inter, Playfair Display) are self-hosted from `src/app/fonts`.
- `/design` is a style preview and will be removed before launch.
- Never import `src/lib/supabase/admin.ts` or `src/lib/env.ts` (server part) from client components.
