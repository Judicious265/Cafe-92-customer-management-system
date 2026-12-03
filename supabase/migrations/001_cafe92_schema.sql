-- Cafe 92 platform: Phase 2 schema (PostgreSQL / Supabase)
-- Run as migration 001. All money is numeric(12,2) in MWK.

create extension if not exists pgcrypto;

-- ---------- Enums ----------
create type order_type as enum ('dine_in', 'delivery');
create type order_status as enum (
  'pending','received','confirmed','preparing','ready',
  'served','out_for_delivery','delivered','completed','cancelled');
create type item_station as enum ('kitchen', 'bar');
create type item_status as enum ('pending','preparing','ready','served','cancelled');
create type payment_method as enum ('cash','airtel_money','tnm_mpamba','bank_transfer');
create type payment_status as enum ('pending','awaiting_verification','verified','failed','refunded');
create type assignment_status as enum ('assigned','accepted','picked_up','delivered','failed','reassigned');
create type notification_kind as enum (
  'new_order','waiter_assignment','kitchen_order','bar_order','ready_for_collection',
  'ready_for_serving','delivery_assignment','delivery_completed','payment_confirmed','order_cancelled');

-- ---------- Access control ----------
create table roles (
  id uuid primary key default gen_random_uuid(),
  code text unique not null,          -- waiter, kitchen, bartender, delivery, finance, supervisor, manager, admin
  name text not null
);
create table permissions (
  id uuid primary key default gen_random_uuid(),
  code text unique not null,          -- e.g. orders.update_status, menu.manage, finance.verify_payment
  description text
);
create table role_permissions (
  role_id uuid references roles(id) on delete cascade,
  permission_id uuid references permissions(id) on delete cascade,
  primary key (role_id, permission_id)
);
create table employees (
  id uuid primary key references auth.users(id) on delete cascade,
  full_name text not null,
  phone text,
  role_id uuid not null references roles(id),
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);

-- Customers use custom nickname auth (server-side only; no direct client access).
create table customers (
  id uuid primary key default gen_random_uuid(),
  customer_code text unique not null default ('CU-' || upper(substr(encode(gen_random_bytes(5),'hex'),1,8))),
  nickname text not null,
  preferred_name text,
  phone text not null,
  phone_verified boolean not null default false,
  credential_hash text not null,      -- argon2 hash of password/PIN
  failed_attempts int not null default 0,
  locked_until timestamptz,
  created_at timestamptz not null default now()
);
create unique index customers_nickname_ci on customers (lower(nickname));
create index customers_phone_idx on customers (phone);

-- ---------- Venue and menu ----------
create table tables (
  id uuid primary key default gen_random_uuid(),
  label text unique not null,
  seats int,
  qr_token text unique not null default encode(gen_random_bytes(12),'hex'),
  assigned_waiter_id uuid references employees(id),
  is_active boolean not null default true
);
create table table_sessions (
  id uuid primary key default gen_random_uuid(),
  table_id uuid not null references tables(id),
  opened_at timestamptz not null default now(),
  closed_at timestamptz
);
create table menu_categories (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  station item_station not null,
  is_alcoholic boolean not null default false,
  sort_order int not null default 0,
  is_active boolean not null default true
);
create table menu_items (
  id uuid primary key default gen_random_uuid(),
  category_id uuid not null references menu_categories(id),
  name text not null,
  description text,
  price numeric(12,2) not null check (price >= 0),
  cost_price numeric(12,2) check (cost_price >= 0),
  image_url text,
  prep_notes text,
  is_available boolean not null default true,
  is_special boolean not null default false,
  created_at timestamptz not null default now()
);
create index menu_items_category_idx on menu_items (category_id);
create table menu_item_customisations (
  id uuid primary key default gen_random_uuid(),
  menu_item_id uuid not null references menu_items(id) on delete cascade,
  group_name text not null,           -- e.g. "Size", "Extras"
  option_name text not null,
  price_delta numeric(12,2) not null default 0,
  is_available boolean not null default true
);

-- ---------- Delivery ----------
create table delivery_zones (
  id uuid primary key default gen_random_uuid(),
  name text unique not null,          -- Lilongwe area name
  is_active boolean not null default true
);
create table delivery_fees (
  id uuid primary key default gen_random_uuid(),
  zone_id uuid not null references delivery_zones(id) on delete cascade,
  fee numeric(12,2) not null check (fee >= 0),
  effective_from timestamptz not null default now()
);

-- ---------- Orders ----------
create table order_number_counters (
  day date primary key,
  last_value int not null default 0
);
create or replace function next_order_number() returns text
language plpgsql as $$
declare d date := (now() at time zone 'Africa/Blantyre')::date; n int;
begin
  insert into order_number_counters(day,last_value) values (d,1)
    on conflict (day) do update set last_value = order_number_counters.last_value + 1
    returning last_value into n;
  return 'C92-' || to_char(d,'YYYYMMDD') || '-' || lpad(n::text,4,'0');
end $$;

create table orders (
  id uuid primary key default gen_random_uuid(),
  order_number text unique not null default next_order_number(),
  idempotency_key text unique not null,
  customer_id uuid not null references customers(id),
  customer_nickname text not null,
  type order_type not null,
  table_id uuid references tables(id),
  table_session_id uuid references table_sessions(id),
  delivery_zone_id uuid references delivery_zones(id),
  delivery_address text, delivery_landmark text, delivery_instructions text, delivery_phone text,
  subtotal numeric(12,2) not null check (subtotal >= 0),
  delivery_fee numeric(12,2) not null default 0 check (delivery_fee >= 0),
  discount numeric(12,2) not null default 0 check (discount >= 0),
  total numeric(12,2) not null check (total >= 0),
  payment_method payment_method not null,
  payment_status payment_status not null default 'pending',
  status order_status not null default 'pending',
  assigned_waiter_id uuid references employees(id),
  special_instructions text,
  age_confirmed boolean not null default false,   -- required when order contains alcohol
  created_at timestamptz not null default now(),
  completed_at timestamptz,
  check (type <> 'dine_in' or table_id is not null),
  check (type <> 'delivery' or (delivery_zone_id is not null and delivery_address is not null and delivery_phone is not null))
);
create index orders_status_idx on orders (status, created_at);
create index orders_customer_idx on orders (customer_id, created_at desc);

create table order_items (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references orders(id) on delete cascade,
  menu_item_id uuid not null references menu_items(id),
  item_name text not null,            -- snapshot
  unit_price numeric(12,2) not null,  -- snapshot
  quantity int not null check (quantity > 0),
  customisations jsonb not null default '[]',
  notes text,
  station item_station not null,
  status item_status not null default 'pending',
  assigned_staff_id uuid references employees(id)
);
create index order_items_order_idx on order_items (order_id);
create index order_items_station_idx on order_items (station, status);

create table order_status_transitions (
  from_status order_status not null,
  to_status order_status not null,
  primary key (from_status, to_status)
);
insert into order_status_transitions values
 ('pending','received'),('pending','cancelled'),
 ('received','confirmed'),('received','cancelled'),
 ('confirmed','preparing'),('confirmed','cancelled'),
 ('preparing','ready'),('preparing','cancelled'),
 ('ready','served'),('ready','out_for_delivery'),
 ('served','completed'),
 ('out_for_delivery','delivered'),
 ('delivered','completed');

create table order_status_history (
  id bigint generated always as identity primary key,
  order_id uuid not null references orders(id) on delete cascade,
  from_status order_status,
  to_status order_status not null,
  changed_by uuid,                    -- employee id, or null for customer/system
  note text,
  changed_at timestamptz not null default now()
);

create or replace function enforce_order_transition() returns trigger
language plpgsql as $$
begin
  if new.status is distinct from old.status then
    if not exists (select 1 from order_status_transitions
                   where from_status = old.status and to_status = new.status) then
      raise exception 'Illegal order status change % -> %', old.status, new.status;
    end if;
    insert into order_status_history(order_id, from_status, to_status, changed_by)
      values (new.id, old.status, new.status, auth.uid());
    if new.status in ('completed','cancelled') then new.completed_at := now(); end if;
  end if;
  return new;
end $$;
create trigger orders_transition before update on orders
  for each row execute function enforce_order_transition();

-- History is append-only
create or replace function block_history_change() returns trigger language plpgsql as $$
begin raise exception 'order_status_history is append-only'; end $$;
create trigger history_no_update before update or delete on order_status_history
  for each row execute function block_history_change();

-- ---------- Delivery assignments ----------
create table delivery_assignments (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references orders(id),
  rider_id uuid not null references employees(id),
  assigned_by uuid not null references employees(id),
  status assignment_status not null default 'assigned',
  assigned_at timestamptz not null default now(),
  picked_up_at timestamptz,
  delivered_at timestamptz
);
create index delivery_assignments_rider_idx on delivery_assignments (rider_id, status);

-- ---------- Payments and finance ----------
create table payments (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references orders(id),
  method payment_method not null,
  amount numeric(12,2) not null check (amount > 0),
  status payment_status not null default 'pending',
  reference text,                     -- mobile money / bank reference
  evidence_url text,
  verified_by uuid references employees(id),
  verified_at timestamptz,
  created_at timestamptz not null default now(),
  -- electronic payments cannot be verified without a reference and a verifier
  check (status <> 'verified' or method = 'cash' or (reference is not null and verified_by is not null))
);
create table payment_transactions (
  id uuid primary key default gen_random_uuid(),
  payment_id uuid not null references payments(id),
  kind text not null,                 -- charge, refund, gateway_event
  amount numeric(12,2) not null,
  gateway text,
  gateway_payload jsonb,
  created_at timestamptz not null default now()
);
create table expenses (
  id uuid primary key default gen_random_uuid(),
  description text not null,
  category text,
  amount numeric(12,2) not null check (amount > 0),
  recorded_by uuid not null references employees(id),
  approved_by uuid references employees(id),
  incurred_on date not null default current_date
);

-- ---------- Marketing ----------
create table promotional_banners (
  id uuid primary key default gen_random_uuid(),
  title text, description text,
  image_url text not null,
  cta_label text, cta_url text,
  sort_order int not null default 0,
  is_active boolean not null default true,
  starts_at timestamptz, ends_at timestamptz
);
create table promotions (
  id uuid primary key default gen_random_uuid(),
  name text not null, description text,
  discount_percent numeric(5,2) check (discount_percent between 0 and 100),
  discount_amount numeric(12,2) check (discount_amount >= 0),
  starts_at timestamptz, ends_at timestamptz,
  is_active boolean not null default true
);

-- ---------- Notifications, feedback, audit, settings ----------
create table notifications (
  id uuid primary key default gen_random_uuid(),
  kind notification_kind not null,
  order_id uuid references orders(id) on delete cascade,
  target_employee_id uuid references employees(id),
  target_role_id uuid references roles(id),
  payload jsonb not null default '{}',
  created_at timestamptz not null default now(),
  acknowledged_at timestamptz,
  acknowledged_by uuid references employees(id)
);
create index notifications_pending_idx on notifications (target_role_id, created_at) where acknowledged_at is null;

create table customer_feedback (
  id uuid primary key default gen_random_uuid(),
  order_id uuid references orders(id),
  customer_id uuid references customers(id),
  rating int check (rating between 1 and 5),
  comment text,
  is_complaint boolean not null default false,
  handled_by uuid references employees(id),
  created_at timestamptz not null default now()
);
create table audit_logs (
  id bigint generated always as identity primary key,
  actor_id uuid,
  action text not null,
  entity text not null,
  entity_id text,
  before jsonb, after jsonb,
  created_at timestamptz not null default now()
);
create table restaurant_settings (
  key text primary key,
  value jsonb not null,               -- name, hours, contact, theme colours, alcohol notice, etc.
  updated_by uuid references employees(id),
  updated_at timestamptz not null default now()
);
insert into restaurant_settings(key, value) values
 ('alcohol_notice', '"Alcohol is not sold to persons under 18."'),
 ('theme', '{"primary":null,"accent":null}');

-- ---------- RLS ----------
create or replace function current_role_code() returns text
language sql stable security definer set search_path = public as $$
  select r.code from employees e join roles r on r.id = e.role_id
  where e.id = auth.uid() and e.is_active
$$;
create or replace function has_permission(p text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from employees e
    join role_permissions rp on rp.role_id = e.role_id
    join permissions pm on pm.id = rp.permission_id
    where e.id = auth.uid() and e.is_active and pm.code = p)
$$;

alter table customers enable row level security;           -- no policies: server (service role) only
alter table orders enable row level security;
alter table order_items enable row level security;
alter table order_status_history enable row level security;
alter table payments enable row level security;
alter table payment_transactions enable row level security;
alter table expenses enable row level security;
alter table notifications enable row level security;
alter table audit_logs enable row level security;
alter table employees enable row level security;
alter table menu_items enable row level security;
alter table menu_categories enable row level security;
alter table promotional_banners enable row level security;

-- Public read of menu and active banners
create policy menu_public_read on menu_items for select using (true);
create policy cats_public_read on menu_categories for select using (is_active);
create policy banners_public_read on promotional_banners for select
  using (is_active and (starts_at is null or starts_at <= now()) and (ends_at is null or ends_at >= now()));

-- Staff access, gated by permission codes (seed these with the roles)
create policy orders_staff_read on orders for select using (has_permission('orders.read'));
create policy orders_staff_update on orders for update using (has_permission('orders.update_status'));
create policy items_staff_read on order_items for select using (has_permission('orders.read'));
create policy items_staff_update on order_items for update using (has_permission('orders.update_status'));
create policy history_staff_read on order_status_history for select using (has_permission('orders.read'));
create policy payments_finance on payments for all using (has_permission('finance.manage')) with check (has_permission('finance.manage'));
create policy expenses_finance on expenses for all using (has_permission('finance.manage')) with check (has_permission('finance.manage'));
create policy notif_read on notifications for select using (
  target_employee_id = auth.uid()
  or target_role_id = (select role_id from employees where id = auth.uid()));
create policy audit_admin_read on audit_logs for select using (has_permission('admin.audit'));
create policy menu_admin_write on menu_items for all using (has_permission('menu.manage')) with check (has_permission('menu.manage'));
create policy employees_self_or_admin on employees for select using (id = auth.uid() or has_permission('admin.users'));
