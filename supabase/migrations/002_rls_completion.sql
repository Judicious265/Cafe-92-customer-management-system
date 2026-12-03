-- 002: Close the RLS gap from 001.
-- In Supabase every table in `public` is exposed through the API; a table WITHOUT
-- row level security is readable/writable with the public anon key. Enable RLS on
-- everything that was missed and add least-privilege policies.

alter table roles enable row level security;
alter table permissions enable row level security;
alter table role_permissions enable row level security;
alter table tables enable row level security;
alter table table_sessions enable row level security;
alter table menu_item_customisations enable row level security;
alter table delivery_zones enable row level security;
alter table delivery_fees enable row level security;
alter table order_number_counters enable row level security;
alter table order_status_transitions enable row level security;
alter table delivery_assignments enable row level security;
alter table promotions enable row level security;
alter table customer_feedback enable row level security;
alter table restaurant_settings enable row level security;

-- Public (customer-facing) reads
create policy customisations_public_read on menu_item_customisations for select using (is_available);
create policy zones_public_read on delivery_zones for select using (is_active);
create policy fees_public_read on delivery_fees for select using (true);
create policy promotions_public_read on promotions for select
  using (is_active and (starts_at is null or starts_at <= now()) and (ends_at is null or ends_at >= now()));
create policy settings_public_read on restaurant_settings for select
  using (key in ('alcohol_notice','theme','restaurant_info','operating_hours','dine_in_payment_timing'));

-- Staff reads / writes (permission-gated)
create policy roles_staff_read on roles for select using (current_role_code() is not null);
create policy permissions_admin_read on permissions for select using (has_permission('admin.roles'));
create policy role_permissions_admin_read on role_permissions for select using (has_permission('admin.roles'));
create policy roles_admin_write on roles for all using (has_permission('admin.roles')) with check (has_permission('admin.roles'));
create policy permissions_admin_write on permissions for all using (has_permission('admin.roles')) with check (has_permission('admin.roles'));
create policy role_permissions_admin_write on role_permissions for all using (has_permission('admin.roles')) with check (has_permission('admin.roles'));

create policy tables_staff_read on tables for select using (has_permission('orders.read') or has_permission('tables.manage'));
create policy tables_admin_write on tables for all using (has_permission('tables.manage')) with check (has_permission('tables.manage'));
create policy sessions_staff_read on table_sessions for select using (has_permission('orders.read'));

create policy zones_admin_write on delivery_zones for all using (has_permission('delivery.configure')) with check (has_permission('delivery.configure'));
create policy fees_admin_write on delivery_fees for all using (has_permission('delivery.configure')) with check (has_permission('delivery.configure'));
create policy customisations_admin_write on menu_item_customisations for all using (has_permission('menu.manage')) with check (has_permission('menu.manage'));
create policy promotions_admin_write on promotions for all using (has_permission('banners.manage')) with check (has_permission('banners.manage'));
create policy banners_admin_write on promotional_banners for all using (has_permission('banners.manage')) with check (has_permission('banners.manage'));
create policy cats_admin_write on menu_categories for all using (has_permission('menu.manage')) with check (has_permission('menu.manage'));
create policy settings_admin_write on restaurant_settings for all using (has_permission('settings.manage')) with check (has_permission('settings.manage'));
create policy settings_staff_read on restaurant_settings for select using (current_role_code() is not null);

create policy assignments_read on delivery_assignments for select
  using (rider_id = auth.uid() or has_permission('delivery.assign'));
create policy assignments_assign on delivery_assignments for insert with check (has_permission('delivery.assign'));
create policy assignments_update on delivery_assignments for update
  using (rider_id = auth.uid() or has_permission('delivery.assign'));

create policy feedback_staff_read on customer_feedback for select using (has_permission('feedback.handle') or has_permission('reports.view'));
create policy feedback_staff_update on customer_feedback for update using (has_permission('feedback.handle'));

create policy payment_tx_finance on payment_transactions for all
  using (has_permission('finance.manage')) with check (has_permission('finance.manage'));

-- order_number_counters and order_status_transitions: RLS on, no policies => only
-- SECURITY DEFINER functions and the service role can touch them. next_order_number()
-- must therefore run with definer rights:
alter function next_order_number() security definer set search_path = public;

-- Staff can mark notifications acknowledged
create policy notif_ack on notifications for update
  using (target_employee_id = auth.uid()
         or target_role_id = (select role_id from employees where id = auth.uid()));

-- Realtime: broadcast only the tables dashboards subscribe to (RLS still filters rows)
alter publication supabase_realtime add table orders, order_items, notifications, delivery_assignments;
