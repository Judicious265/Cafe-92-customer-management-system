# Cafe 92 platform

Next.js (App Router) + TypeScript + Tailwind v4 + Supabase. Built phase by phase.

## Setup

1. `npm install`
2. Copy `.env.example` to `.env.local` and fill in your Supabase keys.
3. Easiest: paste `supabase/all-migrations.sql` into the Supabase SQL editor and run it once on a new project (rebuild it with `npm run db:bundle` after editing a migration). Or run these in order:
   - `supabase/migrations/001_cafe92_schema.sql`
   - `supabase/migrations/002_rls_completion.sql`
   - `supabase/migrations/003_seed_rbac.sql`
   - `supabase/migrations/004_public_content.sql` (public views, testimonials, `public-media` storage bucket)
   - `supabase/migrations/005_customer_auth.sql` (sessions, SMS codes, rate limiter, function lockdown)
   - `supabase/migrations/006_place_order.sql` (transactional `place_order()`, option groups, public delivery fees)
   - `supabase/migrations/007_staff_orders.sql` (staff order functions, table sessions, new-order notifications, closes a staff-update loophole)
   - `supabase/migrations/008_kitchen_bar.sql` (station tickets, station progress, stock switch, tighter staff read access)
4. Optional sample data: run `supabase/seed.sql` in the SQL editor (placeholder menu, prices, delivery areas and tables; edit them to the real Cafe 92 values before launch).
5. `npm run dev`, then open http://localhost:3000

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

## Cart and ordering (Phase 6)

Pages: `/cart`, `/checkout`, `/order/[orderNumber]` (confirmation). The menu has "Add to cart"; items with options open a dialog.

- **The cart holds choices, not prices** (browser localStorage: item, options, quantity, note). Prices and availability are re-read from the live menu for display, and recomputed by the database when the order is placed, so a tampered cart cannot change what is charged.
- **`place_order()`** is one transaction: validates items, options (single-choice groups unless `allow_multiple`), availability, alcohol age confirmation, delivery zone and the current fee; snapshots names and prices onto `order_items`; creates the `payments` row (always `pending`: electronic payments are never marked paid without evidence, Phase 10); writes the first status-history row. It is callable only by the server (service role).
- **Idempotency:** each checkout attempt has one key, so a double tap or retry returns the same order instead of creating a second.
- **Order numbers** `C92-YYYYMMDD-NNNN` come from a per-day counter inside the same transaction and are never reused.
- **Delivery** needs an active zone with a fee (admins manage zones and fees in Phase 11; until then insert rows in `delivery_zones` and `delivery_fees`). **Dine-in** works from `/checkout?table=<qr_token>`; the QR landing flow and waiter views arrive in Phase 7.
- Rate limits: 10 orders per customer and 30 per IP per 10 minutes. Only messages prefixed `C92:` in SQL are shown to customers; anything else is logged and replaced with a generic message.
- Promotions and discounts are not applied yet (`discount` is always 0).

## Dine-in and the waiter dashboard (Phase 7)

**Customers:** each table has a QR code pointing to `/t/<token>`. Scanning it remembers the table (HttpOnly cookie, 12 hours), shows "Ordering for table T7", and checkout sends the order to that table. "Not at this table?" (`/t/leave`) switches back to delivery. Orders from the same table share one open **table session**; a session left open for 12 hours is closed automatically. The customer's order page refreshes itself while the order is in progress.

**Staff:** sign in at `/staff/login` (Supabase Auth, email and password; no self-signup). Create staff as described in `supabase/create-staff.sql`.
- `/staff/waiter` (waiter, supervisor, manager): live board of dine-in orders in columns New, Accepted, In the kitchen or bar, Ready to serve, Served; table panel with open sessions and "yours" for assigned tables. Waiters accept, confirm (send to kitchen), mark served, or cancel with a reason before the kitchen has it. A waiter sees only unassigned orders and their own.
- `/staff/tables` (supervisor, manager, admin): printable QR codes. Set `NEXT_PUBLIC_SITE_URL` to the real website first.
- Staff change orders only through the database functions `advance_order()` and `close_table_session()`, which check the role, the allowed step, and record who did it in the append-only status history. **Migration 007 removes the direct-update permission that migration 001 gave staff**, which would have let any staff member edit payment status through the API.
- New orders create a `notifications` row for the table's waiter (or all waiters; supervisors for delivery). The board polls every 8 seconds for now; instant push with sound is Phase 12.
- Kitchen and bar progress (confirmed to preparing to ready) is Phase 8, so until then a confirmed order waits there; managers can move it for testing.

## Kitchen and bar boards (Phase 8)

`/staff/kitchen` (kitchen, supervisor, manager) and `/staff/bar` (bartender, supervisor, manager). Once a waiter confirms an order, each station gets a **ticket** with only its own items: quantity, options, the customer's note, the item's `prep_notes`, the order note, the table (or "Delivery"), and for the bar the 18+ confirmation. Columns: New, Preparing, Ready. Tickets show minutes waiting and are flagged at 10 minutes ("waiting") and 20 minutes ("LATE"), with text as well as colour.

- Start preparing, mark ready (or "ready now" for quick drinks), and undo a mistaken ready. The order becomes **Preparing** when the first station starts and **Ready** only when every station is ready; waiters are notified (`ready_for_serving`). Each ticket shows what the other station is doing, and the waiter board shows "Kitchen: ready · Bar: waiting".
- **Stock switch:** kitchen and bar can mark their own items out of stock or back in stock; the public menu reflects it at once and it is written to `audit_logs`.
- **Privacy:** kitchen and bar can no longer read `orders`, `order_items`, payments, customers or the `menu_items` base table (which holds `cost_price`) through the API. They get tickets through `station_tickets()` only, so they never see customer names, phone numbers, addresses, prices or payment details.
- Served or cancelled orders update their item statuses automatically and leave the boards.
- Delivery orders also appear on the boards once confirmed, but accepting and confirming delivery orders (a supervisor job) is built in Phase 9. Instant push and sound for new tickets is Phase 12; the boards refresh every 5 seconds meanwhile.

## Delivery management (Phase 9)

Run `supabase/migrations/009_delivery.sql` in the Supabase SQL editor (after 008).

- **Supervisors and managers** open `/staff/delivery`: accept and confirm delivery orders, see which are being prepared, ready or on the way, assign (or reassign) an available rider, and mark delivered orders completed.
- **Riders** (role `delivery`) open `/staff/rider`: they see only their own jobs, with the customer's name, phone, address, items and what to collect. The steps are accept, collect, mark delivered. A rider can decline a new job, or report a failed delivery with a reason; the supervisor then sends another rider.
- Collecting an order moves it to "out for delivery". Only the rider's "delivered" step marks it delivered (and records the time); dispatch alone never does. Managers have no shortcut around the rider steps.
- Customers see delivery progress on their order page, and the rider's name and phone once the rider has accepted.
- Riders cannot read the orders or payments tables directly; they use `rider_jobs()`. Nobody changes assignments directly; all steps go through database functions that check the order of steps.
- Create rider accounts like other staff (`supabase/create-staff.sql`, role `delivery`), and a `supervisor` account for the delivery board.
- Cash collected by riders is not recorded yet; that arrives with finance in Phase 10. Notifications for assignments and deliveries are stored; sound and push alerts arrive in Phase 12.

## Finance (Phase 10)

Run `supabase/migrations/010_finance.sql` in the Supabase SQL editor (after 009).

- **Payments** (`/staff/finance`, finance officers and managers): *To verify* (customers who say they have paid, with their reference), *Served, not yet paid* (so cash and late payments are chased), *Refund due* (cancelled after payment was confirmed), expenses, and the recent transaction history.
- **Sales summary** (`/staff/finance/summary`): today, this week, this month; by payment method, dine-in versus delivery, and item category; delivery charges, discounts, refunds, waiting-for-payment, expenses, net after expenses, and gross profit for items that have a cost price.
- **Sales means confirmed money.** Unpaid or unverified orders are never counted as sales.
- **Electronic payments** (Airtel Money, TNM Mpamba, bank transfer) can only be confirmed with a transaction reference and a named verifier. The database refuses anything else, even a direct update. A reference can be used once per network. Cash needs no reference but still records who confirmed it.
- Customers pay outside the site, then enter their reference on their order page ("I have paid"). The payment then shows as *waiting for us to check it*, never as paid, until finance confirms. A rejected payment goes back to the customer, who can send it again.
- **Refunds** are approved by managers only; **expenses** recorded by finance wait for a manager's approval.
- Nobody can edit payments, transactions, expenses or the audit log directly; every step goes through database functions that write a transaction row and an audit row. A future payment gateway can call the same `confirm_payment` function.
- Payment instructions shown to customers come from the `payment_instructions` setting, for example:
  `insert into restaurant_settings (key, value) values ('payment_instructions', '{"airtel_money":"Send to 099... (Cafe 92)","tnm_mpamba":"Send to 088... (Cafe 92)","bank_transfer":"Bank, account name, number"}');`
  An admin screen for this arrives in Phase 11.
- Completing an order is not blocked by payment status. Completed orders that are still unpaid appear under *Served, not yet paid*, so none are lost.

## Administration and management (Phase 11)

Run `supabase/migrations/011_admin_management.sql` (after 009 and 010), then create at least one staff user with the `admin` role (`supabase/create-staff.sql`).

- **Administration** (`/staff/admin`, admin only): menu categories and items, tables, delivery areas and fees, restaurant settings (details, contact, hours, social links, payment instructions, alcohol notice, dine-in payment timing, late-order limits), homepage banners, staff accounts, a read-only roles matrix, customer lookup/unlock, and the audit log.
- **Operations overview** (`/staff/overview`, supervisor, manager, admin): orders in progress, delayed orders (limits editable in Settings), waiter workload, kitchen/bar queue, deliveries, complaints and recent activity. Supervisors and managers can reassign a dine-in order to another waiter and mark complaints handled.
- **Customer feedback**: a customer can rate a served, delivered or completed order once (1 to 5, optional comment). Ratings of 1 or 2 become complaints.
- **Audit**: every configuration change, staff change and password reset is recorded with who did it, the old value and the new value. The log cannot be edited from the app.
- **Safeguards**: you cannot change your own role or deactivate yourself, built-in roles cannot be removed, and one active administrator must always remain. Settings are validated by the database.
- **Staff passwords**: a new account or a reset shows a temporary password once; hand it over in person. Staff cannot change their own password yet.
- **Not included yet**: image upload (menu and banner pictures use https links), discounts and promotions, custom roles, disabling a customer account.

## Live notifications (Phase 12)

Run `supabase/migrations/012_realtime_notifications.sql` (after 011). In Supabase, Realtime must stay enabled for the project (it is by default); migration 002 already publishes the `notifications`, `orders`, `order_items` and `delivery_assignments` tables.

- **Alerts bell** in the staff header, for every role. It shows unread alerts, plain-language text and a link to the right board, for example "New order C92-… · Table T4" or "Payment for C92-… needs checking".
- **Who gets what** is decided by the database: an alert is addressed to one employee (such as the waiter who owns the table) or to a role (all kitchen staff, all finance staff). Staff only ever see their own and their role's alerts. Reading one clears it for the whole role.
- **Live push** uses Supabase Realtime. If the live connection is not available (weak signal, blocked websockets), the bell checks again every 15 seconds and when the tab is opened or the device comes back online, so nothing is lost. The panel says "Live" or "Checking every 15 seconds".
- **Sound**: a short two-note chime for each new alert, with a Sound on/off switch in the panel. The choice is remembered on that device. Browsers only allow sound after the person has touched the page once, so the first tap or key press after opening the dashboard switches it on.
- **Screen readers** hear new alerts announced, and the browser tab title shows the unread count, for example "(2) Dine-in orders".
- **Boards refresh themselves** when an alert or an order change arrives; the existing timed refresh stays as a backup.
- **Security**: staff can no longer edit notification rows directly. They can only list and mark their own as read through two database functions (`my_notifications`, `ack_notifications`).
- **Not included**: pop-up alerts when the browser is closed (push notifications), and live updates for customers. Customers still see their order page refresh every few seconds.

## Reports and analytics (Phase 13)

Run `supabase/migrations/013_analytics.sql` (after 012). Open **Reports** (`/staff/reports`) as a supervisor, manager, finance user or administrator.

- **Date filters**: pick any From and To date (up to one year), or use Today, Last 7 days, Last 30 days and This month. All dates are Malawi time. The default is the last 7 days.
- **Figures**: orders received, completed, cancelled and pending (open right now); total and net revenue; average order value; average preparation, time to serve and delivery time; revenue by day; when customers order (by hour); popular meals and drinks; top categories; customer trends (new, returning, repeat, dine-in versus delivery, ratings); payment summary by method; waiter performance; rider performance.
- **How things are counted**: revenue is money finance has confirmed, never an unpaid order. Cancelled orders and cancelled items are excluded from sales and popularity. "Completed" means served, delivered or completed. Preparation time runs from the start of cooking to ready, so it is blank until the kitchen uses the start step. Served orders with no confirmed payment are flagged above the charts.
- **Export**: each section downloads as a CSV file (Summary, Daily, By hour, Meals, Drinks, Categories, Waiters, Riders, Payments) for the dates shown, with plain MWK numbers. Cells that could run as spreadsheet formulas are neutralised. There is also a Print button for a paper copy of the page.
- **Security**: one database function builds the report and checks the `reports.view` permission on every call, so waiters, kitchen, bar and riders cannot open it or download exports even by typing the address. Downloads are rate-limited and never cached.
- **Fix included**: the Phase 10 sales summary subtracted a same-day refund twice (once by dropping the payment, once as a refund). Confirmed money now keeps refunded payments and the refund is subtracted once.
- **Not included yet**: PDF or Excel files (CSV opens in Excel), scheduled emailed reports, and comparison with the previous period.

## Security and deployment (Phase 14)

Run `supabase/migrations/014_security_hardening.sql` (after 013), then follow **DEPLOYMENT.md**.

- **Least privilege in the database**: the public API roles used to hold every privilege on every table and relied on row-level security alone. Now visitors can only read the public menu content, signed-in staff can only edit what the admin pages edit, and customer accounts, sign-in codes, sessions and rate limits are server-only. New tables start closed. An automated audit (`npm run db:check`) fails if a table loses row-level security, a privileged function loses its pinned `search_path`, a server-only function becomes callable from the browser, or any role gains write access it should not have.
- **Browser protection**: a Content-Security-Policy limits scripts and connections to this site and your Supabase project, plus clickjacking, content-sniffing, referrer, permissions and HSTS headers. Staff, account, order and checkout pages are never cached. Search engines are told to skip them (`robots.txt` and `noindex`).
- **Already in place from earlier phases**: salted password and PIN hashing, signed httpOnly session cookies, rate limits that fail closed, one-time SMS codes, server-side permission checks on every action and again in the database, an append-only audit log, and no secret keys in browser code (checked by the smoke test).
- **Removed**: the `/design` preview page.
- **Live smoke test**: `node --env-file=.env.local scripts/smoke-live.mjs https://your-site` checks the deployed site and your real Supabase project (public key only, read-only, never prints keys). `--site-only` skips the Supabase part.
- **Dependencies**: `npm audit --omit=dev` reports 0 known vulnerabilities at the time of this phase. Re-run it before each release.

## Testing

- `npm test` unit tests for phone, validation, tokens and the SMS client.
- `npm run db:check` runs all migrations on a real Postgres engine (PGlite) and asserts the constraints, order numbering, status rules and row-level security.
- `npm run test:e2e` drives every account and ordering flow in a real browser against stand-ins for Supabase and the SMS gateway (needs `npx playwright install chromium`; set `E2E_CHROMIUM` to use an existing Chromium binary).

## Notes

- Brand colours default to the Cafe 92 logo palette and are overridable via `restaurant_settings.theme`.
- Fonts (Inter, Playfair Display) are self-hosted from `src/app/fonts`.
- Never import `src/lib/supabase/admin.ts` or `src/lib/env.ts` (server part) from client components.
