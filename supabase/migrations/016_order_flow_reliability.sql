-- Migration 016: reliable order flow and notifications.
--
-- Root causes addressed (found by reading migrations 007/008/012 and reproducing them in the tests):
--  1. A kitchen or bar ticket marked Ready told nobody unless EVERY station on the order was ready. On an order with
--     food and drinks, the waiter heard nothing when the food was ready (and the existing test asserted exactly that).
--  2. The "ready" notification went to ONE named waiter. If that person was inactive, signed out or on another
--     device, nobody else was told, and other waiters cannot see an order that belongs to someone else.
--  3. Nothing noticed an order that stayed too long at a stage unless a supervisor happened to open the overview.
--  4. Repeating a step (second device, double tap) failed with an error instead of being a harmless no-op.
-- Also adds the indexes the live boards and notification queries need.

-- 1. Persistent, de-duplicated notifications -------------------------------------------------------------------
alter type notification_kind add value if not exists 'order_delayed';

alter table notifications add column if not exists dedupe_key text;
create unique index if not exists notifications_dedupe_uidx on notifications (dedupe_key) where dedupe_key is not null;
create index if not exists notifications_employee_pending_idx on notifications (target_employee_id, created_at desc) where acknowledged_at is null;
create index if not exists notifications_order_idx on notifications (order_id);

-- 2. Indexes for the boards and the status checks ---------------------------------------------------------------
create index if not exists order_items_order_station_idx on order_items (order_id, station, status);
create index if not exists orders_waiter_idx on orders (assigned_waiter_id, status) where assigned_waiter_id is not null;
create index if not exists orders_type_status_idx on orders (type, status, created_at);

-- 3. New orders: same recipients as before, now written once even if the trigger ever fires twice ------------------
create or replace function notify_new_order() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_o orders%rowtype; v_table text; v_role uuid; v_items jsonb; v_waiter uuid;
begin
  if new.from_status is not null or new.to_status <> 'pending' then return new; end if;
  select * into v_o from orders where id = new.order_id;
  select label into v_table from tables where id = v_o.table_id;
  select jsonb_agg(jsonb_build_object('name', item_name, 'quantity', quantity)) into v_items
    from order_items where order_id = v_o.id;
  select id into v_role from roles where code = case when v_o.type = 'dine_in' then 'waiter' else 'supervisor' end;
  -- an inactive waiter cannot act on it: tell everyone in the role instead
  v_waiter := case when exists (select 1 from employees where id = v_o.assigned_waiter_id and is_active) then v_o.assigned_waiter_id end;
  insert into notifications (kind, order_id, target_employee_id, target_role_id, payload, dedupe_key)
  values ('new_order', v_o.id, v_waiter, case when v_waiter is null then v_role end,
          jsonb_build_object('order_number', v_o.order_number, 'customer', v_o.customer_nickname, 'type', v_o.type,
                             'table', v_table, 'total', v_o.total, 'payment_status', v_o.payment_status,
                             'special_instructions', v_o.special_instructions, 'items', coalesce(v_items, '[]'::jsonb)),
          'new:' || v_o.id)
  on conflict (dedupe_key) where dedupe_key is not null do nothing;
  return new;
end $$;

-- 4. Progress notifications: kitchen/bar on confirm, front of house when the whole order is ready ---------------
create or replace function notify_order_progress() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_o orders%rowtype; v_table text; v_n int; v_role uuid; v_waiter uuid;
begin
  select * into v_o from orders where id = new.order_id;
  select label into v_table from tables where id = v_o.table_id;

  if new.to_status = 'confirmed' then
    for v_n, v_role in
      select count(*), (select id from roles where code = case i.station when 'kitchen' then 'kitchen' else 'bartender' end)
      from order_items i where i.order_id = v_o.id and i.status <> 'cancelled' group by i.station
    loop
      insert into notifications (kind, order_id, target_role_id, payload, dedupe_key)
      values ((case when (select code from roles where id = v_role) = 'kitchen' then 'kitchen_order' else 'bar_order' end)::notification_kind,
              v_o.id, v_role,
              jsonb_build_object('order_number', v_o.order_number, 'table', v_table, 'type', v_o.type, 'item_lines', v_n),
              'confirmed:' || v_o.id || ':' || v_role)
      on conflict (dedupe_key) where dedupe_key is not null do nothing;
    end loop;
  elsif new.to_status = 'ready' then
    if v_o.type = 'dine_in' then
      -- the order's waiter if they are still active, otherwise every waiter
      v_waiter := case when exists (select 1 from employees where id = v_o.assigned_waiter_id and is_active) then v_o.assigned_waiter_id end;
      insert into notifications (kind, order_id, target_employee_id, target_role_id, payload, dedupe_key)
      values ('ready_for_serving', v_o.id, v_waiter,
              case when v_waiter is null then (select id from roles where code = 'waiter') end,
              jsonb_build_object('order_number', v_o.order_number, 'table', v_table),
              'ready:' || new.id)
      on conflict (dedupe_key) where dedupe_key is not null do nothing;
    else
      insert into notifications (kind, order_id, target_role_id, payload, dedupe_key)
      values ('ready_for_collection', v_o.id, (select id from roles where code = 'supervisor'),
              jsonb_build_object('order_number', v_o.order_number, 'type', v_o.type), 'ready:' || new.id)
      on conflict (dedupe_key) where dedupe_key is not null do nothing;
    end if;
  end if;
  return new;
end $$;

-- 5. Kitchen / bar step: a repeat is a no-op, and a finished station tells the waiter straight away -------------
create or replace function set_station_state(p_order uuid, p_station item_station, p_to item_status) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_role text := current_role_code();
  v_o orders%rowtype;
  v_total int; v_pending int; v_ready int; v_changed int;
  v_table text; v_waiter uuid; v_other_waiting boolean;
begin
  if v_role is null or not (
       (p_station = 'kitchen' and v_role in ('kitchen','supervisor','manager'))
    or (p_station = 'bar'     and v_role in ('bartender','supervisor','manager'))) then
    raise exception 'C92: You cannot update this station.';
  end if;
  if p_to not in ('preparing','ready') then raise exception 'C92: That step is not valid.'; end if;

  select * into v_o from orders where id = p_order for update;   -- one change per order at a time
  if not found then raise exception 'C92: Order not found.'; end if;

  -- Second device or double tap after the whole order is already ready: nothing to do.
  if v_o.status = 'ready' and p_to = 'ready'
     and not exists (select 1 from order_items where order_id = p_order and station = p_station and status in ('pending','preparing')) then
    return;
  end if;
  if v_o.status not in ('confirmed','preparing') then
    raise exception 'C92: This order is now "%" and can no longer be changed here.', v_o.status;
  end if;

  select count(*) filter (where status <> 'cancelled'),
         count(*) filter (where status = 'pending'),
         count(*) filter (where status = 'ready')
    into v_total, v_pending, v_ready
    from order_items where order_id = p_order and station = p_station;
  if v_total = 0 then raise exception 'C92: This order has nothing for this station.'; end if;

  if p_to = 'preparing' then
    if v_pending = 0 and v_ready = 0 then return; end if;          -- already being prepared
    update order_items set status = 'preparing', assigned_staff_id = coalesce(assigned_staff_id, auth.uid())
     where order_id = p_order and station = p_station and status in ('pending','ready');
  else
    if v_ready = v_total then return; end if;                       -- already marked ready
    update order_items set status = 'ready', assigned_staff_id = coalesce(assigned_staff_id, auth.uid())
     where order_id = p_order and station = p_station and status in ('pending','preparing');
  end if;
  get diagnostics v_changed = row_count;

  if v_o.status = 'confirmed' then update orders set status = 'preparing' where id = p_order; end if;
  v_other_waiting := exists (select 1 from order_items where order_id = p_order and status not in ('ready','cancelled'));
  if not v_other_waiting then
    update orders set status = 'ready' where id = p_order and status = 'preparing';   -- the whole-order notice comes from the history trigger
  elsif p_to = 'ready' and v_changed > 0 and v_o.type = 'dine_in' then
    -- This station is done but another one is not: tell the waiter now, so the food is not left to go cold.
    select label into v_table from tables where id = v_o.table_id;
    v_waiter := case when exists (select 1 from employees where id = v_o.assigned_waiter_id and is_active) then v_o.assigned_waiter_id end;
    insert into notifications (kind, order_id, target_employee_id, target_role_id, payload, dedupe_key)
    values ('ready_for_serving', p_order, v_waiter,
            case when v_waiter is null then (select id from roles where code = 'waiter') end,
            jsonb_build_object('order_number', v_o.order_number, 'table', v_table, 'partial', true, 'station', p_station,
                               'waiting_for', case p_station when 'kitchen' then 'bar' else 'kitchen' end),
            'stn:' || p_order || ':' || p_station || ':' || floor(extract(epoch from clock_timestamp()) / 60)::bigint)
    on conflict (dedupe_key) where dedupe_key is not null do nothing;
  end if;
end $$;

-- 6. Waiter / supervisor step: repeating the step someone else just made is a no-op, not an error -----------------
create or replace function advance_order(p_order uuid, p_to order_status, p_note text default null)
returns order_status
language plpgsql security definer set search_path = public as $$
declare
  v_role text := current_role_code();
  v_o orders%rowtype;
  v_note text := nullif(trim(coalesce(p_note, '')), '');
begin
  if v_role is null then raise exception 'C92: Please sign in again.'; end if;
  select * into v_o from orders where id = p_order for update;
  if not found then raise exception 'C92: Order not found.'; end if;
  if v_role = 'waiter' and (v_o.type <> 'dine_in'
      or (v_o.assigned_waiter_id is not null and v_o.assigned_waiter_id <> auth.uid())) then
    raise exception 'C92: This order is assigned to another waiter.';
  end if;
  -- Already there (second device, double tap, slow network retry): succeed without writing a second history row.
  if v_o.status = p_to and p_to <> 'cancelled'
     and exists (select 1 from role_order_transitions where role_code = v_role and to_status = p_to) then
    return p_to;
  end if;
  if not exists (select 1 from role_order_transitions
                 where role_code = v_role and from_status = v_o.status and to_status = p_to) then
    raise exception 'C92: This order is now "%". You cannot change it to "%".', v_o.status, p_to;
  end if;
  if p_to = 'cancelled' and v_note is null then raise exception 'C92: Please give a reason for cancelling.'; end if;
  if length(coalesce(v_note, '')) > 300 then raise exception 'C92: The note is too long.'; end if;

  perform set_config('app.status_note', coalesce(v_note, ''), true);
  update orders
     set status = p_to,
         assigned_waiter_id = case when v_role = 'waiter' and assigned_waiter_id is null then auth.uid() else assigned_waiter_id end
   where id = p_order;
  return p_to;
end $$;

-- 7. Late orders: tell supervisors and managers, once per order per stage ----------------------------------------
-- No scheduler is needed: this runs whenever a supervisor's or manager's screen refreshes its notifications.
create or replace function escalate_late_orders() returns int
language plpgsql security definer set search_path = public as $$
declare v_th jsonb; v_n int := 0; r record; v_role uuid;
begin
  if not pg_try_advisory_xact_lock(hashtext('c92_escalate_late_orders')) then return 0; end if;   -- someone else is already doing it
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

-- my_notifications now checks for late orders first when a supervisor or manager asks (so it can no longer be "stable").
create or replace function my_notifications(p_limit int default 30) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_role uuid; v_code text; v_unread int; v_items jsonb;
begin
  select e.role_id, r.code into v_role, v_code from employees e join roles r on r.id = e.role_id where e.id = auth.uid() and e.is_active;
  if v_role is null then raise exception 'C92: Staff sign-in required.'; end if;
  if v_code in ('supervisor','manager') then perform escalate_late_orders(); end if;
  p_limit := least(greatest(coalesce(p_limit, 30), 1), 100);

  select count(*) into v_unread from notifications n
   where n.acknowledged_at is null and (n.target_employee_id = auth.uid() or (n.target_employee_id is null and n.target_role_id = v_role))
     and n.created_at > now() - interval '3 days';

  select coalesce(jsonb_agg(x order by x.created_at desc), '[]'::jsonb) into v_items from (
    select n.id, n.kind, n.order_id, n.payload->>'order_number' as order_number,
           n.payload - 'items' - 'special_instructions' as payload, n.created_at, n.acknowledged_at
      from notifications n
     where (n.target_employee_id = auth.uid() or (n.target_employee_id is null and n.target_role_id = v_role))
       and ((n.acknowledged_at is null and n.created_at > now() - interval '3 days') or n.acknowledged_at > now() - interval '12 hours')
     order by n.created_at desc limit p_limit) x;

  return jsonb_build_object('unread', v_unread, 'items', v_items);
end $$;
revoke execute on function my_notifications(int) from public, anon;
grant execute on function my_notifications(int) to authenticated;

-- 8. Where every order is right now, with how long the oldest one has waited --------------------------------------
create or replace function stage_summary() returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_role text := current_role_code();
  v_th jsonb;
  v_day timestamptz := date_trunc('day', now() at time zone 'Africa/Blantyre') at time zone 'Africa/Blantyre';
  v jsonb; v_done int;
begin
  if v_role is null or v_role not in ('supervisor','manager','admin') then
    raise exception 'C92: You cannot open the operations overview.'; end if;
  v_th := '{"pending":5,"received":5,"confirmed":5,"preparing":25,"ready":10,"out_for_delivery":45}'::jsonb
          || coalesce((select value from restaurant_settings where key = 'delay_thresholds'), '{}'::jsonb);

  with cur as (
    select o.status, o.type,
           extract(epoch from now() - coalesce((select max(h.changed_at) from order_status_history h where h.order_id = o.id and h.to_status = o.status), o.created_at)) / 60 as mins
      from orders o where o.status in ('pending','received','confirmed','preparing','ready','out_for_delivery')
  ), s as (
    select case when status in ('pending','received') then 'pending'
                when status = 'confirmed' then 'awaiting_preparation'
                when status = 'preparing' then 'preparing'
                when status = 'ready' and type = 'dine_in' then 'ready_to_serve'
                when status = 'ready' then 'awaiting_delivery'
                else 'on_the_way' end as stage,
           mins, (mins > coalesce((v_th->>(status::text))::numeric, 1e9)) as late
      from cur
  )
  select jsonb_object_agg(k, jsonb_build_object(
           'count', (select count(*) from s where s.stage = k),
           'oldest_minutes', coalesce((select floor(max(mins))::int from s where s.stage = k), 0),
           'late', (select count(*) from s where s.stage = k and s.late)))
    into v
    from unnest(array['pending','awaiting_preparation','preparing','ready_to_serve','awaiting_delivery','on_the_way']) k;

  select count(distinct order_id) into v_done from order_status_history
   where changed_at >= v_day and to_status in ('served','delivered','completed');

  return v || jsonb_build_object('completed_today', jsonb_build_object('count', v_done),
                                 'delayed', (select coalesce(sum((value->>'late')::int), 0) from jsonb_each(v)));
end $$;
revoke execute on function stage_summary() from public, anon;
grant execute on function stage_summary() to authenticated;
