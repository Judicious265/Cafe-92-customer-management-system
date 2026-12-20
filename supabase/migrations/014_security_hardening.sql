-- Phase 14: least-privilege table grants.
-- Supabase gives the public "anon" and signed-in "authenticated" roles every privilege on every table and
-- relies on row-level security alone. That is one safety net. This adds a second: those roles only hold the
-- privileges the app really uses, so a future mistake in a policy cannot expose or change a table the app
-- never touches that way. The server (service role) and the SECURITY DEFINER functions are not affected.

-- 1. Start from nothing.
revoke all on all tables in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;

-- 2. Visitors who are not signed in: read the public menu, delivery areas, banners, promotions, testimonials and public settings. Nothing else.
grant select on menu_categories, menu_item_customisations, menu_items_public, delivery_zones_public,
                promotional_banners, promotions, public_testimonials, restaurant_settings to anon;

-- 3. Signed-in staff: read through row-level security (it decides which rows each role sees) ...
grant select on all tables in schema public to authenticated;
-- ... except tables that only the server may touch: customer accounts, sign-in codes, sessions, counters, rate limits.
revoke all on customers, customer_sessions, phone_otps, rate_limits, order_number_counters,
              order_status_transitions, role_order_transitions from authenticated;

-- 4. Staff may edit only what the administration pages edit directly. Orders, payments, deliveries, staff accounts,
--    roles, feedback and the audit log change only through checked database functions.
grant insert, update, delete on menu_categories, menu_items, menu_item_customisations, tables, delivery_zones,
                                delivery_fees, restaurant_settings, promotional_banners, promotions to authenticated;

-- 5. Tables created later start closed for these roles.
alter default privileges in schema public revoke all on tables from anon, authenticated;
alter default privileges in schema public revoke all on sequences from anon, authenticated;
