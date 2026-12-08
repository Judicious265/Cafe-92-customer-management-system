-- Phase 12: live notifications for staff.
-- Notifications are written by the order, delivery, payment and admin functions (earlier phases).
-- This migration controls how staff read and acknowledge them, so a user can only ever see and
-- clear notifications that were meant for them or for their role.

-- 1. Staff may no longer update notification rows directly (the old policy allowed any column).
drop policy if exists notif_ack on notifications;

-- 2. My notifications: addressed to me personally, or to my role. Unread ones always, read ones for 12 hours.
create or replace function my_notifications(p_limit int default 30) returns jsonb
language plpgsql security definer set search_path = public stable as $$
declare v_role uuid; v_unread int; v_items jsonb;
begin
  select role_id into v_role from employees where id = auth.uid() and is_active;
  if v_role is null then raise exception 'C92: Staff sign-in required.'; end if;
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

-- 3. Acknowledge: only notifications meant for me or my role; null ids means all of mine. Returns how many changed.
create or replace function ack_notifications(p_ids uuid[] default null) returns int
language plpgsql security definer set search_path = public as $$
declare v_role uuid; v_n int;
begin
  select role_id into v_role from employees where id = auth.uid() and is_active;
  if v_role is null then raise exception 'C92: Staff sign-in required.'; end if;
  update notifications n set acknowledged_at = now(), acknowledged_by = auth.uid()
   where n.acknowledged_at is null
     and (n.target_employee_id = auth.uid() or (n.target_employee_id is null and n.target_role_id = v_role))
     and (p_ids is null or n.id = any (p_ids));
  get diagnostics v_n = row_count;
  return v_n;
end $$;

revoke execute on function my_notifications(int), ack_notifications(uuid[]) from public, anon;
grant execute on function my_notifications(int), ack_notifications(uuid[]) to authenticated;

-- 4. Realtime already publishes notifications, orders, order_items and delivery_assignments (002);
--    row-level security decides which events each signed-in user receives.
