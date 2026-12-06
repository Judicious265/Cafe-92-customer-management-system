-- Phase 8: kitchen and bar boards.
--
-- Kitchen and bar staff never read the orders tables directly: those hold customer phone numbers,
-- delivery addresses and payment details they do not need. They get a "station ticket" through
-- station_tickets(), which returns only what the preparation job needs, and they change progress
-- through set_station_state(). (Migration 001 gave them 'orders.read'; that is narrowed here.)

-- 1. Who may read orders / items / the menu base table (which holds cost_price) directly.
drop policy if exists orders_staff_read on orders;
create policy orders_staff_read on orders for select using (
  has_permission('orders.read') and (
    case current_role_code()
      when 'waiter'    then type = 'dine_in' and (assigned_waiter_id is null or assigned_waiter_id = auth.uid())
      when 'kitchen'   then false
      when 'bartender' then false
      else true
    end
  )
);
-- (order_items_staff_read from 007 already follows the visible orders.)

drop policy if exists menu_staff_read on menu_items;
create policy menu_staff_read on menu_items for select using (has_permission('menu.manage'));

-- 2. Station tickets: what one station has to make for each order that has been confirmed.
create or replace function station_tickets(p_station item_station default null) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_role text := current_role_code();
  v_station item_station;
begin
  v_station := case v_role when 'kitchen' then 'kitchen'::item_station when 'bartender' then 'bar'::item_station else p_station end;
  if v_role is null or v_role not in ('kitchen','bartender','supervisor','manager') or v_station is null then
    raise exception 'C92: You cannot open this board.';
  end if;

  return coalesce((
    select jsonb_agg(q.t order by q.created)
    from (
      select o.created_at as created,
        jsonb_build_object(
          'order_id', o.id, 'order_number', o.order_number, 'type', o.type, 'table', tb.label,
          'status', o.status, 'created_at', o.created_at,
          'special_instructions', o.special_instructions,
          'age_confirmed', o.age_confirmed,
          'station_state', s.state, 'other_station_state', x.state,
          'items', s.items
        ) as t
      from orders o
      left join tables tb on tb.id = o.table_id
      cross join lateral (
        select jsonb_agg(jsonb_build_object('id', i.id, 'name', i.item_name, 'quantity', i.quantity,
                 'customisations', i.customisations, 'notes', i.notes, 'prep_notes', m.prep_notes, 'status', i.status)
               order by i.item_name) as items,
               case when bool_and(i.status = 'ready') then 'ready'
                    when bool_or(i.status in ('preparing','ready')) then 'preparing'
                    else 'pending' end as state
        from order_items i left join menu_items m on m.id = i.menu_item_id
        where i.order_id = o.id and i.station = v_station and i.status <> 'cancelled'
      ) s
      cross join lateral (
        select case when count(*) = 0 then null
                    when bool_and(i.status = 'ready') then 'ready'
                    when bool_or(i.status in ('preparing','ready')) then 'preparing'
                    else 'pending' end as state
        from order_items i where i.order_id = o.id and i.station <> v_station and i.status <> 'cancelled'
      ) x
      where o.status in ('confirmed','preparing','ready') and s.items is not null
    ) q
  ), '[]'::jsonb);
end $$;

-- 3. Move one station's part of an order forward. When every station is ready, the order becomes ready.
create or replace function set_station_state(p_order uuid, p_station item_station, p_to item_status) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_role text := current_role_code();
  v_o orders%rowtype;
  v_total int; v_pending int; v_ready int;
begin
  if v_role is null or not (
       (p_station = 'kitchen' and v_role in ('kitchen','supervisor','manager'))
    or (p_station = 'bar'     and v_role in ('bartender','supervisor','manager'))) then
    raise exception 'C92: You cannot update this station.';
  end if;
  if p_to not in ('preparing','ready') then raise exception 'C92: That step is not valid.'; end if;

  select * into v_o from orders where id = p_order for update;
  if not found then raise exception 'C92: Order not found.'; end if;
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
    if v_pending = 0 and v_ready = 0 then raise exception 'C92: Already being prepared.'; end if;
    update order_items set status = 'preparing', assigned_staff_id = coalesce(assigned_staff_id, auth.uid())
     where order_id = p_order and station = p_station and status in ('pending','ready');
  else
    if v_ready = v_total then raise exception 'C92: Already marked ready.'; end if;
    update order_items set status = 'ready', assigned_staff_id = coalesce(assigned_staff_id, auth.uid())
     where order_id = p_order and station = p_station and status in ('pending','preparing');
  end if;

  if v_o.status = 'confirmed' then update orders set status = 'preparing' where id = p_order; end if;
  if not exists (select 1 from order_items where order_id = p_order and status not in ('ready','cancelled')) then
    update orders set status = 'ready' where id = p_order and status = 'preparing';
  end if;
end $$;

-- 4. "We have run out": switch an item off (or back on) straight away. Customers see it at once.
create or replace function set_item_availability(p_item uuid, p_available boolean) returns void
language plpgsql security definer set search_path = public as $$
declare v_role text := current_role_code(); v_station item_station; v_before boolean;
begin
  select c.station, m.is_available into v_station, v_before
    from menu_items m join menu_categories c on c.id = m.category_id where m.id = p_item;
  if not found then raise exception 'C92: Item not found.'; end if;
  if v_role is null or not (v_role in ('manager','supervisor','admin')
      or (v_role = 'kitchen' and v_station = 'kitchen') or (v_role = 'bartender' and v_station = 'bar')) then
    raise exception 'C92: You cannot change this item.';
  end if;
  update menu_items set is_available = p_available where id = p_item;
  insert into audit_logs (actor_id, action, entity, entity_id, before, after)
    values (auth.uid(), 'menu_item.availability', 'menu_items', p_item::text,
            jsonb_build_object('is_available', v_before), jsonb_build_object('is_available', p_available));
end $$;

revoke execute on function station_tickets(item_station), set_station_state(uuid, item_station, item_status),
  set_item_availability(uuid, boolean) from public, anon;
grant execute on function station_tickets(item_station), set_station_state(uuid, item_station, item_status),
  set_item_availability(uuid, boolean) to authenticated, service_role;

-- 5. Keep item statuses in step with the order when it is served, delivered or cancelled.
create or replace function sync_items_with_order() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.status is distinct from old.status then
    if new.status in ('served','delivered') then
      update order_items set status = 'served' where order_id = new.id and status <> 'cancelled';
    elsif new.status = 'cancelled' then
      update order_items set status = 'cancelled' where order_id = new.id and status <> 'served';
    end if;
  end if;
  return new;
end $$;
drop trigger if exists orders_sync_items on orders;
create trigger orders_sync_items after update of status on orders
  for each row execute function sync_items_with_order();

-- 6. Notifications as an order moves: kitchen/bar when confirmed, front of house when ready.
create or replace function notify_order_progress() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_o orders%rowtype; v_table text; v_n int; v_role uuid;
begin
  select * into v_o from orders where id = new.order_id;
  select label into v_table from tables where id = v_o.table_id;

  if new.to_status = 'confirmed' then
    for v_n, v_role in
      select count(*), (select id from roles where code = case i.station when 'kitchen' then 'kitchen' else 'bartender' end)
      from order_items i where i.order_id = v_o.id and i.status <> 'cancelled' group by i.station
    loop
      insert into notifications (kind, order_id, target_role_id, payload)
      values ((case when (select code from roles where id = v_role) = 'kitchen' then 'kitchen_order' else 'bar_order' end)::notification_kind,
              v_o.id, v_role,
              jsonb_build_object('order_number', v_o.order_number, 'table', v_table, 'type', v_o.type, 'item_lines', v_n));
    end loop;
  elsif new.to_status = 'ready' then
    if v_o.type = 'dine_in' then
      insert into notifications (kind, order_id, target_employee_id, target_role_id, payload)
      values ('ready_for_serving', v_o.id, v_o.assigned_waiter_id,
              case when v_o.assigned_waiter_id is null then (select id from roles where code = 'waiter') end,
              jsonb_build_object('order_number', v_o.order_number, 'table', v_table));
    else
      insert into notifications (kind, order_id, target_role_id, payload)
      values ('ready_for_collection', v_o.id, (select id from roles where code = 'supervisor'),
              jsonb_build_object('order_number', v_o.order_number, 'type', v_o.type));
    end if;
  end if;
  return new;
end $$;
drop trigger if exists history_notify_progress on order_status_history;
create trigger history_notify_progress after insert on order_status_history
  for each row execute function notify_order_progress();
