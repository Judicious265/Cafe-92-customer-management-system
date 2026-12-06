-- Phase 9: delivery management.
-- Flow for a delivery order:
--   pending -> received -> confirmed   (supervisor, with advance_order)
--   confirmed -> preparing -> ready    (kitchen / bar, Phase 8)
--   a supervisor assigns a rider       (assign_delivery; can be done any time from "confirmed")
--   rider accepts, picks up, delivers  (rider_update); pick-up moves the order ready -> out_for_delivery,
--                                      and ONLY the rider's "delivered" moves it to delivered. Dispatch alone never does.
--   delivered -> completed             (supervisor)
-- Riders can read nothing directly: they see only their own jobs through rider_jobs().

-- 1. One live assignment per order. -------------------------------------------------------------
create unique index if not exists delivery_assignments_one_live
  on delivery_assignments (order_id) where status in ('assigned','accepted','picked_up');
alter table delivery_assignments add column if not exists note text;
alter table delivery_assignments add column if not exists accepted_at timestamptz;

-- 2. Nobody changes assignments directly any more: only the functions below. --------------------
drop policy if exists assignments_assign on delivery_assignments;
drop policy if exists assignments_update on delivery_assignments;

-- 3. Least-privilege reads. -------------------------------------------------------------------
-- Riders get no direct access to orders (they use rider_jobs()); history follows order visibility.
drop policy if exists orders_staff_read on orders;
create policy orders_staff_read on orders for select using (
  has_permission('orders.read') and (
    case current_role_code()
      when 'waiter'    then type = 'dine_in' and (assigned_waiter_id is null or assigned_waiter_id = auth.uid())
      when 'kitchen'   then false
      when 'bartender' then false
      when 'delivery'  then false
      else true
    end
  )
);
drop policy if exists history_staff_read on order_status_history;
create policy history_staff_read on order_status_history for select using (
  has_permission('orders.read') and exists (select 1 from orders o where o.id = order_status_history.order_id)
);

-- 4. Who may make which order steps. ------------------------------------------------------------
-- Supervisors complete delivered orders. Dispatch and delivery steps belong to the rider functions,
-- so managers no longer have a shortcut that would mark an order delivered without the rider.
insert into role_order_transitions (role_code, from_status, to_status) values ('supervisor','delivered','completed')
  on conflict do nothing;
delete from role_order_transitions
  where role_code = 'manager' and to_status in ('out_for_delivery','delivered') and from_status in ('ready','out_for_delivery');

-- Dine-in and delivery orders follow different last steps.
create or replace function enforce_order_type_flow() returns trigger
language plpgsql as $$
begin
  if new.status is distinct from old.status then
    if new.type = 'delivery' and new.status = 'served' then
      raise exception 'C92: Delivery orders are not served at a table.'; end if;
    if new.type = 'dine_in' and new.status in ('out_for_delivery','delivered') then
      raise exception 'C92: Dine-in orders are not delivered.'; end if;
  end if;
  return new;
end $$;
drop trigger if exists orders_type_flow on orders;
create trigger orders_type_flow before update on orders
  for each row execute function enforce_order_type_flow();

-- 5. Supervisor view: delivery orders in progress and the riders who could take them. -------------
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

-- 6. Assign (or reassign) a rider. -----------------------------------------------------------------
create or replace function assign_delivery(p_order uuid, p_rider uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_role text := current_role_code();
  v_o orders%rowtype; v_live delivery_assignments%rowtype; v_new uuid;
begin
  if v_role is null or v_role not in ('supervisor','manager') then
    raise exception 'C92: You cannot assign deliveries.'; end if;
  select * into v_o from orders where id = p_order for update;
  if not found or v_o.type <> 'delivery' then raise exception 'C92: Delivery order not found.'; end if;
  if v_o.status not in ('confirmed','preparing','ready','out_for_delivery') then
    raise exception 'C92: Confirm the order first. A rider can be assigned once it is confirmed.'; end if;
  if not exists (select 1 from employees e join roles r on r.id = e.role_id
                 where e.id = p_rider and e.is_active and r.code = 'delivery') then
    raise exception 'C92: That person is not an active delivery rider.'; end if;

  select * into v_live from delivery_assignments
    where order_id = p_order and status in ('assigned','accepted','picked_up') for update;
  if found then
    if v_live.status = 'picked_up' then
      raise exception 'C92: The rider has already collected this order. Ask the rider to report a failed delivery first.'; end if;
    if v_live.rider_id = p_rider then raise exception 'C92: This rider already has the order.'; end if;
    update delivery_assignments set status = 'reassigned', note = coalesce(note, 'Reassigned by supervisor') where id = v_live.id;
    insert into notifications (kind, order_id, target_employee_id, payload)
      values ('delivery_assignment', p_order, v_live.rider_id,
              jsonb_build_object('order_number', v_o.order_number, 'event', 'removed'));
  elsif v_o.status = 'out_for_delivery' and not exists (
      select 1 from delivery_assignments where order_id = p_order and status = 'failed') then
    raise exception 'C92: This order is already on its way.';
  end if;

  insert into delivery_assignments (order_id, rider_id, assigned_by)
    values (p_order, p_rider, auth.uid()) returning id into v_new;
  insert into notifications (kind, order_id, target_employee_id, payload)
    values ('delivery_assignment', p_order, p_rider,
            jsonb_build_object('order_number', v_o.order_number, 'event', 'assigned'));
  return v_new;
end $$;

-- 7. The rider's own jobs: active ones, plus what they delivered in the last day. ---------------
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

-- 8. Rider steps. -------------------------------------------------------------------------------------
create or replace function rider_update(p_assignment uuid, p_step text, p_note text default null) returns text
language plpgsql security definer set search_path = public as $$
declare
  v_a delivery_assignments%rowtype; v_o orders%rowtype;
  v_note text := nullif(trim(coalesce(p_note, '')), '');
begin
  if current_role_code() is distinct from 'delivery' then raise exception 'C92: This action is for delivery riders.'; end if;
  if length(coalesce(v_note,'')) > 300 then raise exception 'C92: The note is too long.'; end if;
  select * into v_a from delivery_assignments where id = p_assignment and rider_id = auth.uid() for update;
  if not found then raise exception 'C92: This delivery is not assigned to you.'; end if;
  select * into v_o from orders where id = v_a.order_id for update;

  if p_step = 'accept' then
    if v_a.status <> 'assigned' then raise exception 'C92: This delivery is already %.', v_a.status; end if;
    update delivery_assignments set status = 'accepted', accepted_at = now() where id = v_a.id;
    insert into notifications (kind, order_id, target_role_id, payload)
      values ('delivery_assignment', v_o.id, (select id from roles where code = 'supervisor'),
              jsonb_build_object('order_number', v_o.order_number, 'event', 'accepted'));

  elsif p_step = 'picked_up' then
    if v_a.status <> 'accepted' then raise exception 'C92: Accept the delivery before collecting it.'; end if;
    if v_o.status = 'ready' then
      perform set_config('app.status_note', 'Collected by rider', true);
      update orders set status = 'out_for_delivery' where id = v_o.id;
    elsif v_o.status <> 'out_for_delivery' then
      raise exception 'C92: This order is not ready yet. Please wait for the kitchen.';
    end if;
    update delivery_assignments set status = 'picked_up', picked_up_at = now() where id = v_a.id;

  elsif p_step = 'delivered' then
    if v_a.status <> 'picked_up' or v_o.status <> 'out_for_delivery' then
      raise exception 'C92: Collect the order before marking it delivered.'; end if;
    perform set_config('app.status_note', coalesce(v_note, 'Delivered by rider'), true);
    update orders set status = 'delivered' where id = v_o.id;
    update delivery_assignments set status = 'delivered', delivered_at = now(), note = coalesce(v_note, note) where id = v_a.id;
    insert into notifications (kind, order_id, target_role_id, payload)
      values ('delivery_completed', v_o.id, (select id from roles where code = 'supervisor'),
              jsonb_build_object('order_number', v_o.order_number));

  elsif p_step in ('failed','decline') then
    if v_a.status not in ('assigned','accepted','picked_up') then raise exception 'C92: This delivery is already %.', v_a.status; end if;
    if p_step = 'decline' and v_a.status <> 'assigned' then raise exception 'C92: You have already accepted this delivery.'; end if;
    if v_note is null then raise exception 'C92: Please give a reason.'; end if;
    update delivery_assignments set status = case p_step when 'decline' then 'reassigned' else 'failed' end::assignment_status,
           note = v_note where id = v_a.id;
    insert into notifications (kind, order_id, target_role_id, payload)
      values ('delivery_assignment', v_o.id, (select id from roles where code = 'supervisor'),
              jsonb_build_object('order_number', v_o.order_number,
                                 'event', case p_step when 'decline' then 'declined' else 'failed' end, 'reason', v_note));
  else
    raise exception 'C92: That action is not valid.';
  end if;
  return p_step;
end $$;

revoke execute on function delivery_board(), assign_delivery(uuid, uuid), rider_jobs(), rider_update(uuid, text, text)
  from public, anon;
grant execute on function delivery_board(), assign_delivery(uuid, uuid), rider_jobs(), rider_update(uuid, text, text)
  to authenticated, service_role;
