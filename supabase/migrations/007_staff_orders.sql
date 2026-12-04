-- Phase 7: staff order handling (waiter dashboard) and table sessions.
--
-- SECURITY FIX: migration 001 let any staff member with 'orders.update_status' UPDATE any column of
-- any order straight through the public API (for example set payment_status = 'verified').
-- Order changes now go ONLY through the functions below, which check the caller's role and the
-- allowed status steps. Direct updates by staff are removed.

drop policy if exists orders_staff_update on orders;
drop policy if exists items_staff_update on order_items;

-- Who may move an order from which status to which. Table-driven so later phases (kitchen, bar,
-- delivery, finance) just add rows. RLS on with no policies: only the functions below can read it.
create table if not exists role_order_transitions (
  role_code text not null,
  from_status order_status not null,
  to_status order_status not null,
  primary key (role_code, from_status, to_status)
);
alter table role_order_transitions enable row level security;

insert into role_order_transitions (role_code, from_status, to_status) values
  ('waiter','pending','received'),   ('waiter','received','confirmed'), ('waiter','ready','served'),
  ('waiter','pending','cancelled'),  ('waiter','received','cancelled'),
  ('supervisor','pending','received'), ('supervisor','received','confirmed'), ('supervisor','ready','served'),
  ('supervisor','pending','cancelled'), ('supervisor','received','cancelled')
on conflict do nothing;
-- Managers may make any step the order engine allows (this includes cancelling after confirmation).
insert into role_order_transitions (role_code, from_status, to_status)
  select 'manager', from_status, to_status from order_status_transitions
on conflict do nothing;

-- The status history can carry a note (e.g. the reason for a cancellation).
create or replace function enforce_order_transition() returns trigger
language plpgsql as $$
begin
  if new.status is distinct from old.status then
    if not exists (select 1 from order_status_transitions
                   where from_status = old.status and to_status = new.status) then
      raise exception 'Illegal order status change % -> %', old.status, new.status;
    end if;
    insert into order_status_history(order_id, from_status, to_status, changed_by, note)
      values (new.id, old.status, new.status, auth.uid(), nullif(current_setting('app.status_note', true), ''));
    if new.status in ('completed','cancelled') then new.completed_at := now(); end if;
  end if;
  return new;
end $$;

-- Staff can only SEE what their job needs. A waiter sees dine-in orders that are unassigned or theirs.
drop policy if exists orders_staff_read on orders;
create policy orders_staff_read on orders for select using (
  has_permission('orders.read') and (
    current_role_code() <> 'waiter'
    or (type = 'dine_in' and (assigned_waiter_id is null or assigned_waiter_id = auth.uid()))
  )
);
drop policy if exists items_staff_read on order_items;
create policy items_staff_read on order_items for select using (
  has_permission('orders.read')
  and exists (select 1 from orders o where o.id = order_items.order_id)   -- inherits the order visibility above
);

-- Move an order to the next status. The ONLY way staff change an order.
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

-- Close a table's session once nothing there is still being prepared.
create or replace function close_table_session(p_session uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v_role text := current_role_code();
begin
  if v_role is null or v_role not in ('waiter','supervisor','manager') then
    raise exception 'C92: You cannot close table sessions.'; end if;
  if exists (select 1 from orders where table_session_id = p_session
             and status in ('pending','received','confirmed','preparing','ready')) then
    raise exception 'C92: This table still has orders in progress.'; end if;
  update table_sessions set closed_at = now() where id = p_session and closed_at is null;
end $$;

revoke execute on function advance_order(uuid, order_status, text), close_table_session(uuid) from public, anon;
grant execute on function advance_order(uuid, order_status, text), close_table_session(uuid) to authenticated, service_role;

-- A table session that was never closed (guests left, nobody closed it) must not swallow tomorrow's orders.
create or replace function rotate_stale_table_session() returns trigger
language plpgsql security definer set search_path = public as $$
declare v table_sessions%rowtype;
begin
  if new.type = 'dine_in' and new.table_session_id is not null then
    select * into v from table_sessions where id = new.table_session_id;
    if v.closed_at is null and v.opened_at < now() - interval '12 hours' then
      update table_sessions set closed_at = now() where id = v.id;
      insert into table_sessions (table_id) values (v.table_id) returning id into new.table_session_id;
    end if;
  end if;
  return new;
end $$;
drop trigger if exists orders_rotate_session on orders;
create trigger orders_rotate_session before insert on orders
  for each row execute function rotate_stale_table_session();

-- Tell the right people about a new order (the dashboards show it; sound and push arrive in Phase 12).
create or replace function notify_new_order() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_o orders%rowtype; v_table text; v_role uuid; v_items jsonb;
begin
  if new.from_status is not null or new.to_status <> 'pending' then return new; end if;
  select * into v_o from orders where id = new.order_id;
  select label into v_table from tables where id = v_o.table_id;
  select jsonb_agg(jsonb_build_object('name', item_name, 'quantity', quantity)) into v_items
    from order_items where order_id = v_o.id;
  select id into v_role from roles where code = case when v_o.type = 'dine_in' then 'waiter' else 'supervisor' end;
  insert into notifications (kind, order_id, target_employee_id, target_role_id, payload)
  values ('new_order', v_o.id,
          v_o.assigned_waiter_id,
          case when v_o.assigned_waiter_id is null then v_role end,
          jsonb_build_object('order_number', v_o.order_number, 'customer', v_o.customer_nickname, 'type', v_o.type,
                             'table', v_table, 'total', v_o.total, 'payment_status', v_o.payment_status,
                             'special_instructions', v_o.special_instructions, 'items', coalesce(v_items, '[]'::jsonb)));
  return new;
end $$;
drop trigger if exists history_notify_new_order on order_status_history;
create trigger history_notify_new_order after insert on order_status_history
  for each row execute function notify_new_order();

-- Waiters see which table sessions are open. (Existing policy covers anyone with orders.read.)
create index if not exists orders_table_session_idx on orders (table_session_id);
