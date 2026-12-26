# Going live: Cafe 92 on Vercel and Supabase

Do these in order. Nothing here needs you to share a key with anyone: keys go into Vercel and into your own `.env.local` only.

## 1. Supabase (database)

1. Create the project (done) and open **SQL Editor**.
2. Run `supabase/all-migrations.sql` once on a new project. If you already ran some migrations, run only the new ones, in order: `009` to `014`.
   `014_security_hardening.sql` removes privileges the public API roles do not need. Run it last.
3. Optional sample data: `supabase/seed.sql`. Replace sample menu, prices, areas and tables with the real Cafe 92 values.
4. **Authentication → Providers → Email**: keep email sign-in on (staff use it). Turn **Allow new users to sign up** off, so nobody can create their own staff account.
5. **Authentication → Rate limits**: leave the defaults on.
6. **Database → Replication**: Realtime must be on for `notifications`, `orders`, `order_items` and `delivery_assignments` (migration 002 does this; check it).
7. **Project settings → API**: copy the Project URL, the `anon` public key and the `service_role` key. The `service_role` key bypasses every rule. It goes only into Vercel's server settings below and is never pasted into chat, email or code.

## 2. First administrator

Staff accounts are made by an administrator, so the very first one is made by you:

1. **Authentication → Users → Add user**: your email and a strong password (tick "Auto confirm").
2. In the SQL editor, run `supabase/create-staff.sql` after editing three values: the full name, your email, and the role (change `'waiter'` to `'admin'`).
3. Sign in at `/staff/login`, open **Administration → Staff accounts**, and create everyone else there (waiters, kitchen, bar, riders, finance, supervisor, manager). The page shows a temporary password once; hand it over in person.

## 3. Vercel (website)

Project settings → **Environment Variables**, for Production (and Preview if you use it):

| Name | Value | Visible to browsers? |
|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | Project URL | yes (public) |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | the `anon` key | yes (public) |
| `NEXT_PUBLIC_SITE_URL` | your live address, e.g. `https://cafe92.example.com` (https, no trailing slash) | yes (public) |
| `SUPABASE_SERVICE_ROLE_KEY` | the `service_role` key | **no, server only** |
| `CUSTOMER_SESSION_SECRET` | a long random string: `openssl rand -base64 48` | **no, server only** |
| `AT_USERNAME`, `AT_API_KEY` | Africa's Talking (use `sandbox` while testing) | **no, server only** |
| `AT_SENDER_ID` | optional approved sender name | no |

Never put the service-role key or the Africa's Talking key into a variable that starts with `NEXT_PUBLIC_`; those are shipped to every visitor.
After changing variables, **redeploy** (Deployments → the latest → Redeploy). `NEXT_PUBLIC_` values are baked in at build time.

Also: Vercel account → enable 2FA; GitHub → make the repository **private** (Settings → General → Danger zone → Change visibility).

## 4. Test it live (from your own computer)

```
npm install
cp .env.example .env.local        # fill in the same Supabase values (public ones are enough for the smoke test)
node --env-file=.env.local scripts/smoke-live.mjs https://your-site.vercel.app
```

It checks the security headers, that staff and customer pages need a sign-in, that no secret key is in the website, and that anonymous visitors cannot read or change orders, payments, customers or staff through your Supabase API. Every line should say PASS. If one says FAIL, the line explains what to fix; paste that line (never a key) to get help.

## 5. Walk through it once as each person

1. Customer: register, order a drink for delivery, watch the status change.
2. Waiter, kitchen, bar, finance, rider, supervisor, manager, administrator: sign in and do one real step each. Use the sample data, not a real customer's money.
3. Pay with each method once (cash, Airtel Money, TNM Mpamba, bank transfer) and confirm that electronic payments need a reference and are confirmed by finance.
4. Africa's Talking: register with a real phone number to receive the SMS code. While your account is on `sandbox`, messages only appear in the Africa's Talking simulator.
5. Reports: open **Reports** and download a CSV.

## 6. Before you tell customers

- Replace sample content in **Administration** (menu, prices, delivery areas and fees, hours, payment instructions, alcohol notice).
- Print the table QR codes (**Table QR codes**) and test one with a phone.
- Add your own domain in Vercel (Domains), then update `NEXT_PUBLIC_SITE_URL` and redeploy.
- Supabase: take a backup before opening (Database → Backups; paid plans have daily backups, the free plan does not, so export the database from time to time).

## Known limits

- Passwords for staff are reset by an administrator; staff cannot change their own yet.
- Menu and banner pictures use web links; uploading from the admin pages is not built yet.
- Discounts and promotions are stored but not applied to orders.
- No automatic emails or scheduled reports. CSV exports are manual.
- The automated tests use stand-ins for Supabase and Africa's Talking; the live smoke test above is how you confirm the real ones.

## Picture uploads (menu photos and banners)

Administration > Menu and Homepage banners let an admin choose a picture from the phone gallery or computer.
The browser shrinks it first; the server checks it is a real JPEG, PNG or WebP, fixes its rotation, removes
hidden metadata such as GPS location, converts it to WebP and stores it in the public `public-media` bucket
(created by migration 004). Nothing extra to set up: the same `SUPABASE_SERVICE_ROLE_KEY` is used on the server.
Pictures are limited to 4 MB before shrinking (Vercel's request limit is 4.5 MB). A link to a picture elsewhere
still works under "Or use a picture link instead".

## Homepage banner focus (migration 015)

Run `supabase/migrations/015_banner_focal_point.sql` in the Supabase SQL Editor (after 014). It adds an optional
focus point to each banner. In Administration > Homepage banners, open a banner, tap the part of the picture that must
always stay visible (for example the Cafe 92 sign), and check the "Wide screen" and "Phone" previews before saving.
Until the migration is run the site keeps working; banners just use the automatic focus.

## Migration 016: order flow reliability

Run `supabase/migrations/016_order_flow_reliability.sql` in the Supabase SQL editor (after 015). It is safe to run once; it adds indexes and replaces
the order functions in place. It also adds late-order alerts for supervisors and managers and the "where every order is" counts on the overview.

To check what happened to a particular order, run this in the SQL editor (replace the number):

```sql
select n.created_at, n.kind, n.target_employee_id, r.code as target_role, n.payload->>'partial' as partial, n.acknowledged_at
from notifications n left join roles r on r.id = n.target_role_id
where n.order_id = (select id from orders where order_number = 'C92-YYYYMMDD-NNNN') order by n.created_at;
```

Tests: `npm run db:check` (fast, in-process), `npm run db:check:concurrency` (real PostgreSQL server, simultaneous connections, reads the change events the database emits).

## Migration 017: menu management and approvals

Run `supabase/migrations/017_menu_change_approval.sql` after 016.

| Role | What they can do on the menu |
| --- | --- |
| Admin, Supervisor | Add and edit categories and items directly (permission `menu.manage`). |
| Kitchen, Bartender | Suggest changes for their own station only (food or drinks). Nothing is saved until approved. They never see cost prices. (permission `menu.propose`) |
| Manager, Supervisor, Admin | Approve or reject suggestions on **Staff > Menu**. Rejecting needs a short reason. |

Kitchen and bartender are given `menu.propose` rather than `menu.manage` on purpose: `menu.manage` lets a signed-in account write to the menu tables directly through the API, which would skip the approval step.
Approvers get a bell notification for each new suggestion; the person who suggested it is told the outcome. Menu photos can be uploaded by admin, supervisor, kitchen and bartender; homepage banners stay admin-only.

## Migration 018: delivery location sharing

Run `supabase/migrations/018_delivery_locations.sql` in the Supabase SQL editor **after 017** (order: 016, 017, 018). It is safe to run before or after the new site deploys.

- Customers choose a delivery location at checkout: current GPS location, a pin on the map, a pasted Google Maps link, or written directions only. They must confirm it before ordering.
- Coordinates live in a separate, locked table (`order_delivery_locations`). Only the assigned rider, supervisors and managers can see them, through the existing delivery board and rider functions. Riders lose sight of the pin once the order is delivered.
- Coordinates, map links and resolved addresses are erased 30 days after the order (runs automatically with the late-order check).
- Older orders keep working and show "Incomplete delivery location".
- Map: Leaflet with OpenStreetMap tiles, no key needed. OSM's tile policy suits small volumes; if traffic grows, set `NEXT_PUBLIC_MAP_TILE_URL` to a paid tile provider.
- Street-name lookup (Nominatim) and short `maps.app.goo.gl` link resolution are best effort. If they fail, the pin still works.
- Browser GPS only works over HTTPS (Vercel provides this). The site's Permissions-Policy now allows geolocation for its own pages (`geolocation=(self)`).
- Test on a real phone: tap "Use my current location", place an order, then open it as the rider and tap NAVIGATE TO CUSTOMER.
