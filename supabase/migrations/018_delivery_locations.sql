-- Migration 018: delivery location sharing (GPS pin, map pin, Google Maps link, written directions).
--
-- One row per delivery order, keyed by the order. It is a separate table on purpose:
--  * every signed-in staff role that can read orders can read ALL columns of the orders table, and a customer's exact
--    coordinates must reach only the assigned rider and authorised management;
--  * this table has row-level security and NO policies and NO grants, so it can only be read through the functions
--    below (the rider's own jobs, the supervisor delivery board) and by the server for the customer's own order.
-- Existing address, landmark and instructions stay on orders (not duplicated). Old orders simply have no row and show
-- "incomplete delivery location". Coordinates are kept only as long as needed (see purge below).

create table if not exists order_delivery_locations (
  order_id uuid primary key references orders(id) on delete cascade,
  latitude numeric(9,6) check (latitude between -90 and 90),
  longitude numeric(9,6) check (longitude between -180 and 180),
  source text not null check (source in ('gps','pin','link','written')),
  location_confirmed boolean not null default false,
  area text check (area is null or length(area) <= 100),
  resolved_address text check (resolved_address is null or length(resolved_address) <= 300),
  google_maps_url text check (google_maps_url is null or (length(google_maps_url) <= 500 and google_maps_url ~ '^https://')),
  accuracy_m integer check (accuracy_m is null or accuracy_m between 0 and 100000),
  location_updated_at timestamptz not null default now(),
  purged_at timestamptz,
  check ((latitude is null) = (longitude is null)),
  check (source = 'written' or latitude is not null or purged_at is not null)
);
alter table order_delivery_locations enable row level security;      -- no policies, no grants: functions only

-- Delivery area box and retention period use the defaults below (Lilongwe box; 30 days). They can be made editable later.


-- Validate and tidy a location sent with an order. Returns null when none was sent (older clients).
create or replace function _clean_delivery_location(p jsonb) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_src text; v_lat numeric; v_lng numeric; v_b jsonb; v_area text; v_res text; v_url text; v_acc int;
begin
  if p is null or jsonb_typeof(p) <> 'object' then return null; end if;
  v_src := p->>'source';
  if v_src is null or v_src not in ('gps','pin','link','written') then raise exception 'C92: Please confirm your delivery location.'; end if;
  if coalesce((p->>'confirmed')::boolean, false) is not true then raise exception 'C92: Please confirm your delivery location.'; end if;
  v_area := nullif(btrim(coalesce(p->>'area', '')), '');
  v_res  := nullif(btrim(coalesce(p->>'resolved_address', '')), '');
  if length(coalesce(v_area, '')) > 100 or length(coalesce(v_res, '')) > 300 then raise exception 'C92: Delivery details are too long.'; end if;
  if v_src = 'written' then
    return jsonb_build_object('source', v_src, 'latitude', null, 'longitude', null, 'area', v_area, 'resolved_address', null, 'google_maps_url', null, 'accuracy_m', null);
  end if;
  begin v_lat := (p->>'latitude')::numeric; v_lng := (p->>'longitude')::numeric;
  exception when others then raise exception 'C92: That location is not valid. Please choose it again.'; end;
  if v_lat is null or v_lng is null or v_lat not between -90 and 90 or v_lng not between -180 and 180 then
    raise exception 'C92: That location is not valid. Please choose it again.'; end if;
  if v_lat not between -17.2 and -9.3 or v_lng not between 32.6 and 36.0 then
    raise exception 'C92: That location is outside Malawi. Please choose your delivery point again.'; end if;
  v_b := coalesce((select value from restaurant_settings where key = 'delivery_bounds'), '{"south":-14.25,"north":-13.75,"west":33.6,"east":34.0}'::jsonb);
  if v_lat < (v_b->>'south')::numeric or v_lat > (v_b->>'north')::numeric or v_lng < (v_b->>'west')::numeric or v_lng > (v_b->>'east')::numeric then
    raise exception 'C92: That location is outside our Lilongwe delivery area. Please move the pin, or call us.'; end if;
  v_url := nullif(btrim(coalesce(p->>'google_maps_url', '')), '');
  if v_url is not null and (length(v_url) > 500 or v_url !~ '^https://') then v_url := null; end if;     -- only a plain https link is kept
  begin v_acc := nullif(p->>'accuracy_m', '')::int; exception when others then v_acc := null; end;
  if v_acc is not null and (v_acc < 0 or v_acc > 100000) then v_acc := null; end if;
  return jsonb_build_object('source', v_src, 'latitude', round(v_lat, 6), 'longitude', round(v_lng, 6), 'area', v_area, 'resolved_address', v_res,
                            'google_maps_url', v_url, 'accuracy_m', v_acc);
end $$;
revoke execute on function _clean_delivery_location(jsonb) from public, anon, authenticated;

-- One place decides what a location looks like to the screens.
create or replace function _delivery_location_json(p_order uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('latitude', l.latitude, 'longitude', l.longitude, 'source', l.source, 'confirmed', l.location_confirmed,
                            'area', l.area, 'resolved_address', l.resolved_address, 'google_maps_url', l.google_maps_url,
                            'accuracy_m', l.accuracy_m, 'updated_at', l.location_updated_at)
    from order_delivery_locations l where l.order_id = p_order
$$;
revoke execute on function _delivery_location_json(uuid) from public, anon, authenticated;

-- Order placement now stores the location in the same transaction as the order.
create or replace function place_order(p jsonb) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_customer customers%rowtype;
  v_key text := nullif(trim(p->>'idempotency_key'), '');
  v_type order_type;
  v_method payment_method;
  v_existing orders%rowtype;
  v_table tables%rowtype;
  v_session_id uuid;
  v_zone delivery_zones%rowtype;
  v_fee numeric(12,2) := 0;
  v_address text; v_landmark text; v_instr text; v_phone text; v_special text;
  v_age boolean := coalesce((p->>'age_confirmed')::boolean, false);
  v_item jsonb; v_menu menu_items%rowtype; v_cat menu_categories%rowtype;
  v_qty int; v_notes text; v_opt_id uuid; v_opt menu_item_customisations%rowtype;
  v_opts jsonb; v_seen uuid[]; v_groups text[]; v_delta numeric(12,2); v_unit numeric(12,2);
  v_lines jsonb := '[]'::jsonb;
  v_subtotal numeric(12,2) := 0;
  v_has_alcohol boolean := false;
  v_order orders%rowtype;
  v_line jsonb;
  v_loc jsonb;
begin
  -- ---- who and what -------------------------------------------------------------------
  select * into v_customer from customers where id = nullif(p->>'customer_id','')::uuid;
  if not found then raise exception 'C92: Please sign in to place an order.'; end if;
  if v_key is null or length(v_key) < 8 or length(v_key) > 100 then
    raise exception 'C92: Invalid request. Please try again.';
  end if;

  -- Serialise retries of the same request, then replay instead of duplicating.
  perform pg_advisory_xact_lock(hashtextextended(v_key, 0));
  select * into v_existing from orders where idempotency_key = v_key;
  if found then
    if v_existing.customer_id <> v_customer.id then raise exception 'C92: Invalid request. Please try again.'; end if;
    return jsonb_build_object('order_id', v_existing.id, 'order_number', v_existing.order_number,
                              'total', v_existing.total, 'replayed', true);
  end if;

  begin v_type := (p->>'type')::order_type; exception when others then
    raise exception 'C92: Choose dine-in or delivery.'; end;
  begin v_method := (p->>'payment_method')::payment_method; exception when others then
    raise exception 'C92: Choose a payment method.'; end;

  v_special := nullif(trim(p->>'special_instructions'), '');
  if length(coalesce(v_special,'')) > 500 then raise exception 'C92: Special instructions are too long.'; end if;

  -- ---- where ----------------------------------------------------------------------------
  if v_type = 'dine_in' then
    select * into v_table from tables where qr_token = p->>'table_token' and is_active;
    if not found then raise exception 'C92: This table code is not valid. Please scan the QR code again.'; end if;
    select id into v_session_id from table_sessions where table_id = v_table.id and closed_at is null
      order by opened_at desc limit 1;
    if v_session_id is null then
      insert into table_sessions (table_id) values (v_table.id) returning id into v_session_id;
    end if;
  else
    select * into v_zone from delivery_zones where id = nullif(p->>'delivery_zone_id','')::uuid and is_active;
    if not found then raise exception 'C92: Please choose a delivery area in Lilongwe.'; end if;
    select fee into v_fee from delivery_fees
      where zone_id = v_zone.id and effective_from <= now() order by effective_from desc limit 1;
    if v_fee is null then raise exception 'C92: Delivery to this area is not available yet.'; end if;
    v_address  := nullif(trim(p->>'delivery_address'), '');
    v_landmark := nullif(trim(p->>'delivery_landmark'), '');
    v_instr    := nullif(trim(p->>'delivery_instructions'), '');
    v_phone    := nullif(trim(p->>'delivery_phone'), '');
    -- 018: a confirmed map pin (or a written-directions fallback) travels with the order.
    v_loc := _clean_delivery_location(p->'location');
    if v_loc is not null and v_loc->>'latitude' is not null and v_address is null then
      v_address := coalesce(v_loc->>'resolved_address', 'Pinned location (see map)');
    end if;
    if v_address is null or length(v_address) < 5 then raise exception 'C92: Please enter your delivery address.'; end if;
    if length(v_address) > 300 or length(coalesce(v_landmark,'')) > 200 or length(coalesce(v_instr,'')) > 300 then
      raise exception 'C92: Delivery details are too long.'; end if;
    if v_phone is null or v_phone !~ '^\+265[89][0-9]{8}$' then
      raise exception 'C92: Please enter a valid Malawi phone number for the rider.'; end if;
  end if;

  -- ---- items --------------------------------------------------------------------------
  if jsonb_typeof(p->'items') <> 'array' or jsonb_array_length(p->'items') = 0 then
    raise exception 'C92: Your cart is empty.'; end if;
  if jsonb_array_length(p->'items') > 30 then raise exception 'C92: Too many different items in one order.'; end if;

  for v_item in select * from jsonb_array_elements(p->'items') loop
    begin v_qty := (v_item->>'quantity')::int; exception when others then v_qty := 0; end;
    if v_qty is null or v_qty < 1 or v_qty > 20 then raise exception 'C92: Quantity must be between 1 and 20.'; end if;
    v_notes := nullif(trim(v_item->>'notes'), '');
    if length(coalesce(v_notes,'')) > 200 then raise exception 'C92: An item note is too long.'; end if;

    select * into v_menu from menu_items where id = nullif(v_item->>'menu_item_id','')::uuid;
    if not found then raise exception 'C92: An item in your cart is no longer on the menu.'; end if;
    select * into v_cat from menu_categories where id = v_menu.category_id;
    if not v_menu.is_available or not v_cat.is_active then
      raise exception 'C92: "%" is currently unavailable. Please remove it from your cart.', v_menu.name; end if;
    if v_cat.is_alcoholic then v_has_alcohol := true; end if;

    v_opts := '[]'::jsonb; v_seen := '{}'; v_groups := '{}'; v_delta := 0;
    for v_opt_id in select (jsonb_array_elements_text(coalesce(v_item->'option_ids','[]'::jsonb)))::uuid loop
      if v_opt_id = any(v_seen) then raise exception 'C92: Duplicate option selected for "%".', v_menu.name; end if;
      v_seen := v_seen || v_opt_id;
      select * into v_opt from menu_item_customisations
        where id = v_opt_id and menu_item_id = v_menu.id and is_available;
      if not found then raise exception 'C92: An option for "%" is no longer available.', v_menu.name; end if;
      if not v_opt.allow_multiple and v_opt.group_name = any(v_groups) then
        raise exception 'C92: Choose only one "%" option for "%".', v_opt.group_name, v_menu.name; end if;
      v_groups := v_groups || v_opt.group_name;
      v_delta := v_delta + v_opt.price_delta;
      v_opts := v_opts || jsonb_build_object('group', v_opt.group_name, 'option', v_opt.option_name,
                                            'price_delta', v_opt.price_delta);
    end loop;

    v_unit := v_menu.price + v_delta;     -- unit_price snapshot includes option charges
    v_subtotal := v_subtotal + v_unit * v_qty;
    v_lines := v_lines || jsonb_build_object('menu_item_id', v_menu.id, 'name', v_menu.name, 'unit', v_unit,
      'qty', v_qty, 'opts', v_opts, 'notes', v_notes, 'station', v_cat.station);
  end loop;

  if v_has_alcohol and not v_age then
    raise exception 'C92: Please confirm you are 18 or older to order alcohol.'; end if;

  -- ---- create ---------------------------------------------------------------------------
  insert into orders (idempotency_key, customer_id, customer_nickname, type, table_id, table_session_id,
      delivery_zone_id, delivery_address, delivery_landmark, delivery_instructions, delivery_phone,
      subtotal, delivery_fee, discount, total, payment_method, special_instructions, age_confirmed,
      assigned_waiter_id)
    values (v_key, v_customer.id, v_customer.nickname, v_type, v_table.id, v_session_id,
      v_zone.id, v_address, v_landmark, v_instr, v_phone,
      v_subtotal, v_fee, 0, v_subtotal + v_fee, v_method, v_special, v_has_alcohol and v_age,
      v_table.assigned_waiter_id)
    returning * into v_order;

  if v_loc is not null then
    insert into order_delivery_locations (order_id, latitude, longitude, source, area, resolved_address, google_maps_url, accuracy_m, location_confirmed)
    values (v_order.id, (v_loc->>'latitude')::numeric, (v_loc->>'longitude')::numeric, v_loc->>'source', v_loc->>'area',
            v_loc->>'resolved_address', v_loc->>'google_maps_url', (v_loc->>'accuracy_m')::int, true);
  end if;

  for v_line in select * from jsonb_array_elements(v_lines) loop
    insert into order_items (order_id, menu_item_id, item_name, unit_price, quantity, customisations, notes, station)
      values (v_order.id, (v_line->>'menu_item_id')::uuid, v_line->>'name', (v_line->>'unit')::numeric,
              (v_line->>'qty')::int, v_line->'opts', v_line->>'notes', (v_line->>'station')::item_station);
  end loop;

  insert into order_status_history (order_id, from_status, to_status, note)
    values (v_order.id, null, 'pending', 'Order placed by customer');

  -- Expected payment. Electronic payments stay 'pending' until staff verify evidence (Phase 10).
  if v_order.total > 0 then
    insert into payments (order_id, method, amount, status) values (v_order.id, v_method, v_order.total, 'pending');
  end if;

  return jsonb_build_object('order_id', v_order.id, 'order_number', v_order.order_number,
                            'total', v_order.total, 'replayed', false);
end $$;
revoke execute on function place_order(jsonb) from public, anon, authenticated;
grant execute on function place_order(jsonb) to service_role;

-- Supervisor / manager delivery board: each order carries its location (or null for older orders).
create or replace function delivery_board() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_role text := current_role_code(); v_orders jsonb; v_riders jsonb; v_recent jsonb;
begin
  if v_role is null or v_role not in ('supervisor','manager') then
    raise exception 'C92: You cannot open the delivery board.'; end if;

  select coalesce(jsonb_agg(x order by x->>'created_at'), '[]') into v_orders from (
    select jsonb_build_object(
      'id', o.id, 'order_number', o.order_number, 'status', o.status, 'created_at', o.created_at,
      'zone', z.name, 'address', o.delivery_address, 'landmark', o.delivery_landmark,
      'location', _delivery_location_json(o.id),
      'instructions', o.delivery_instructions, 'phone', o.delivery_phone, 'customer', o.customer_nickname,
      'total', o.total, 'payment_method', o.payment_method, 'payment_status', o.payment_status,
      'item_count', (select coalesce(sum(i.quantity),0) from order_items i where i.order_id = o.id and i.status <> 'cancelled'),
      'assignment', (select jsonb_build_object('id', a.id, 'status', a.status, 'rider_id', a.rider_id,
                        'rider_name', e.full_name, 'rider_phone', e.phone, 'note', a.note, 'assigned_at', a.assigned_at,
                        'picked_up_at', a.picked_up_at)
                     from delivery_assignments a join employees e on e.id = a.rider_id
                     where a.order_id = o.id order by a.assigned_at desc limit 1)
    ) as x
    from orders o left join delivery_zones z on z.id = o.delivery_zone_id
    where o.type = 'delivery' and o.status in ('pending','received','confirmed','preparing','ready','out_for_delivery')
  ) s;

  select coalesce(jsonb_agg(x order by x->>'name'), '[]') into v_riders from (
    select jsonb_build_object('id', e.id, 'name', e.full_name, 'phone', e.phone,
      'active_jobs', (select count(*) from delivery_assignments a
                      where a.rider_id = e.id and a.status in ('assigned','accepted','picked_up'))) as x
    from employees e join roles r on r.id = e.role_id
    where r.code = 'delivery' and e.is_active
  ) s;

  select coalesce(jsonb_agg(x order by (x->>'at') desc), '[]') into v_recent from (
    select jsonb_build_object('id', o.id, 'order_number', o.order_number, 'status', o.status, 'rider_name', e.full_name,
      'delivered_at', a.delivered_at, 'at', coalesce(a.delivered_at, o.created_at)) as x
    from orders o
    left join lateral (select * from delivery_assignments a2 where a2.order_id = o.id order by a2.assigned_at desc limit 1) a on true
    left join employees e on e.id = a.rider_id
    where o.type = 'delivery' and o.status = 'delivered'
    order by coalesce(a.delivered_at, o.created_at) desc limit 10
  ) s;

  return jsonb_build_object('orders', v_orders, 'riders', v_riders, 'delivered', v_recent);
end $$;

-- Rider: the location of the rider's OWN active jobs only (hidden again once delivered).
create or replace function rider_jobs() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_jobs jsonb;
begin
  if current_role_code() is distinct from 'delivery' then raise exception 'C92: This page is for delivery riders.'; end if;
  select coalesce(jsonb_agg(x order by (x->>'assigned_at')), '[]') into v_jobs from (
    select jsonb_build_object(
      'assignment_id', a.id, 'assignment_status', a.status, 'assigned_at', a.assigned_at,
      'accepted_at', a.accepted_at, 'picked_up_at', a.picked_up_at, 'delivered_at', a.delivered_at,
      'order_id', o.id, 'order_number', o.order_number, 'order_status', o.status,
      'customer', o.customer_nickname, 'phone', o.delivery_phone, 'zone', z.name,
      'address', o.delivery_address, 'landmark', o.delivery_landmark, 'instructions', o.delivery_instructions,
      'location', case when a.status = 'delivered' then null
                       else _delivery_location_json(o.id) end,
      'total', o.total, 'payment_method', o.payment_method, 'payment_status', o.payment_status,
      'items', (select coalesce(jsonb_agg(jsonb_build_object('name', i.item_name, 'quantity', i.quantity) order by i.item_name), '[]')
                from order_items i where i.order_id = o.id and i.status <> 'cancelled')
    ) as x
    from delivery_assignments a join orders o on o.id = a.order_id
    left join delivery_zones z on z.id = o.delivery_zone_id
    where a.rider_id = auth.uid()
      and (a.status in ('assigned','accepted','picked_up') or (a.status = 'delivered' and a.delivered_at > now() - interval '1 day'))
  ) s;
  return v_jobs;
end $$;

-- Customers' own order page (server only): a location is returned only for the customer's own order.
create or replace function customer_order_location(p_customer uuid, p_order uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select _delivery_location_json(o.id) from orders o where o.id = p_order and o.customer_id = p_customer
$$;
revoke execute on function customer_order_location(uuid, uuid) from public, anon, authenticated;
grant execute on function customer_order_location(uuid, uuid) to service_role;

-- Keep coordinates only as long as needed: after the retention period (default 30 days) the pin, link and resolved
-- address are erased; the written directions on the order itself remain. Runs whenever late orders are checked.
create or replace function purge_old_delivery_locations() returns int
language plpgsql security definer set search_path = public as $$
declare v_days int; v_n int;
begin
  v_days := greatest(coalesce((select (value #>> '{}')::int from restaurant_settings where key = 'location_retention_days'), 30), 1);
  update order_delivery_locations set latitude = null, longitude = null, google_maps_url = null, resolved_address = null, accuracy_m = null, purged_at = now()
   where purged_at is null and latitude is not null and location_updated_at < now() - make_interval(days => v_days);
  get diagnostics v_n = row_count;
  return v_n;
end $$;
revoke execute on function purge_old_delivery_locations() from public, anon, authenticated;
create index if not exists order_delivery_locations_updated_idx on order_delivery_locations (location_updated_at) where purged_at is null and latitude is not null;

-- Late-order check (016) also tidies old locations.
create or replace function escalate_late_orders() returns int
language plpgsql security definer set search_path = public as $$
declare v_th jsonb; v_n int := 0; r record; v_role uuid;
begin
  if not pg_try_advisory_xact_lock(hashtext('c92_escalate_late_orders')) then return 0; end if;   -- someone else is already doing it
  perform purge_old_delivery_locations();
  v_th := '{"pending":5,"received":5,"confirmed":5,"preparing":25,"ready":10,"out_for_delivery":45}'::jsonb
          || coalesce((select value from restaurant_settings where key = 'delay_thresholds'), '{}'::jsonb);
  for r in
    select o.id, o.order_number, o.status, o.type, t.label as tbl, w.full_name as waiter,
           floor(m.mins)::int as minutes, (v_th->>(o.status::text))::int as lim, m.since
      from orders o
      left join tables t on t.id = o.table_id
      left join employees w on w.id = o.assigned_waiter_id
      cross join lateral (select coalesce((select max(h.changed_at) from order_status_history h where h.order_id = o.id and h.to_status = o.status), o.created_at) as since) s
      cross join lateral (select extract(epoch from now() - s.since) / 60 as mins, s.since as since) m
     where v_th ? (o.status::text) and o.status in ('pending','received','confirmed','preparing','ready','out_for_delivery')
       and m.mins > (v_th->>(o.status::text))::numeric
  loop
    for v_role in select id from roles where code in ('supervisor','manager') loop
      insert into notifications (kind, order_id, target_role_id, payload, dedupe_key)
      values ('order_delayed', r.id, v_role,
              jsonb_build_object('order_number', r.order_number, 'status', r.status, 'type', r.type, 'table', r.tbl,
                                 'waiter', r.waiter, 'minutes', r.minutes, 'limit', r.lim),
              'late:' || r.id || ':' || r.status || ':' || floor(extract(epoch from r.since))::bigint || ':' || v_role)
      on conflict (dedupe_key) where dedupe_key is not null do nothing;
      if found then v_n := v_n + 1; end if;
    end loop;
  end loop;
  return v_n;
end $$;
revoke execute on function escalate_late_orders() from public, anon, authenticated;
