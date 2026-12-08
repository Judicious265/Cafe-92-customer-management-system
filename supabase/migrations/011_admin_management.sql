-- Phase 11: management and administration.
--   * every configuration change is written to audit_logs by a trigger, so no screen can forget to log it;
--   * the admin cannot lock themselves out or remove the last active admin;
--   * employee and customer account tools, the audit viewer, the operations overview, waiter reassignment
--     and customer feedback handling all go through checked database functions.

-- 1. Audit every configuration change. -----------------------------------------------------------
create or replace function audit_config_change() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_old jsonb := case when tg_op <> 'INSERT' then to_jsonb(old) - 'qr_token' end;
  v_new jsonb := case when tg_op <> 'DELETE' then to_jsonb(new) - 'qr_token' end;
  v_row jsonb := coalesce(v_new, v_old);
begin
  if tg_op = 'UPDATE' then
    if v_old = v_new then return null; end if;
    -- The kitchen's sold-out switch is already audited by set_item_availability.
    if tg_table_name = 'menu_items' and (v_old - 'is_available') = (v_new - 'is_available') then return null; end if;
  end if;
  insert into audit_logs (actor_id, action, entity, entity_id, before, after)
    values (coalesce(auth.uid(), nullif(current_setting('app.actor', true), '')::uuid),
            'config.' || lower(tg_op), tg_table_name,
            coalesce(v_row->>'id', v_row->>'key', (v_row->>'role_id') || ':' || (v_row->>'permission_id')),
            v_old, v_new);
  return null;
end $$;

do $$
declare t text;
begin
  foreach t in array array['menu_categories','menu_items','menu_item_customisations','tables','delivery_zones','delivery_fees',
                           'restaurant_settings','promotional_banners','promotions','roles','role_permissions','employees']
  loop
    execute format('drop trigger if exists audit_%1$s on %1$I', t);
    execute format('create trigger audit_%1$s after insert or update or delete on %1$I for each row execute function audit_config_change()', t);
  end loop;
end $$;

-- 2. Settings: only known keys, sensible values, who changed them. ---------------------------------
create or replace function check_setting() returns trigger
language plpgsql security definer set search_path = public as $$
declare k text; v jsonb := new.value;
begin
  if new.key not in ('alcohol_notice','theme','restaurant_info','operating_hours','dine_in_payment_timing',
                     'social_links','contact_info','payment_instructions','delay_thresholds') then
    raise exception 'C92: Unknown setting "%".', new.key; end if;
  if new.key = 'dine_in_payment_timing' and v not in ('"after_meal"', '"before_meal"') then
    raise exception 'C92: Payment timing must be after the meal or before the meal.'; end if;
  if new.key = 'alcohol_notice' and (jsonb_typeof(v) <> 'string' or length(v #>> '{}') > 500) then
    raise exception 'C92: The alcohol notice must be text of at most 500 characters.'; end if;
  if new.key in ('restaurant_info','contact_info','social_links','operating_hours','payment_instructions','theme') then
    if jsonb_typeof(v) <> 'object' then raise exception 'C92: This setting must be a set of fields.'; end if;
    for k in select jsonb_object_keys(v) loop
      if jsonb_typeof(v->k) not in ('string','null') or length(coalesce(v->>k, '')) > 400 then
        raise exception 'C92: "%" must be short text.', k; end if;
    end loop;
  end if;
  if new.key = 'payment_instructions' then
    for k in select jsonb_object_keys(v) loop
      if k not in ('airtel_money','tnm_mpamba','bank_transfer') then raise exception 'C92: Unknown payment method "%".', k; end if;
    end loop;
  end if;
  if new.key = 'delay_thresholds' then
    if jsonb_typeof(v) <> 'object' then raise exception 'C92: This setting must be a set of fields.'; end if;
    for k in select jsonb_object_keys(v) loop
      if k not in ('pending','received','confirmed','preparing','ready','out_for_delivery')
         or jsonb_typeof(v->k) <> 'number' or (v->>k)::numeric < 1 or (v->>k)::numeric > 600 then
        raise exception 'C92: Delay limits must be between 1 and 600 minutes.'; end if;
    end loop;
  end if;
  new.updated_at := now();
  new.updated_by := coalesce(auth.uid(), nullif(current_setting('app.actor', true), '')::uuid);
  return new;
end $$;
drop trigger if exists settings_check on restaurant_settings;
create trigger settings_check before insert or update on restaurant_settings
  for each row execute function check_setting();

-- 3. No lock-outs. -----------------------------------------------------------------------------------
create or replace function protect_admin_role() returns trigger
language plpgsql security definer set search_path = public as $$
declare v_role text; v_perm text;
begin
  if tg_table_name = 'role_permissions' then
    select code into v_role from roles where id = old.role_id;
    select code into v_perm from permissions where id = old.permission_id;
    if tg_op in ('DELETE','UPDATE') and v_role = 'admin' and v_perm in ('admin.users','admin.roles','admin.audit','settings.manage') then
      raise exception 'C92: The administrator role must keep its account, role, audit and settings permissions.'; end if;
  else
    if old.code in ('waiter','kitchen','bartender','delivery','finance','supervisor','manager','admin') then
      raise exception 'C92: The built-in roles cannot be removed or renamed.'; end if;
  end if;
  return case tg_op when 'DELETE' then old else new end;
end $$;
drop trigger if exists role_permissions_protect on role_permissions;
create trigger role_permissions_protect before update or delete on role_permissions
  for each row execute function protect_admin_role();
drop trigger if exists roles_protect on roles;
create trigger roles_protect before update of code or delete on roles
  for each row execute function protect_admin_role();

-- 4. Employee accounts. ----------------------------------------------------------------------------------
create or replace function admin_list_employees() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not has_permission('admin.users') then raise exception 'C92: You cannot manage staff accounts.'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('id', e.id, 'name', e.full_name, 'phone', e.phone, 'role', r.code,
            'role_name', r.name, 'active', e.is_active, 'email', u.email, 'created_at', e.created_at,
            'last_sign_in_at', u.last_sign_in_at) order by e.is_active desc, r.code, e.full_name)
          from employees e join roles r on r.id = e.role_id left join auth.users u on u.id = e.id), '[]');
end $$;

create or replace function admin_set_employee(p_id uuid, p_role_code text, p_active boolean, p_name text, p_phone text default null)
returns void
language plpgsql security definer set search_path = public as $$
declare v_e employees%rowtype; v_old_role text; v_role uuid;
  v_name text := trim(coalesce(p_name, '')); v_phone text := nullif(trim(coalesce(p_phone, '')), '');
begin
  if not has_permission('admin.users') then raise exception 'C92: You cannot manage staff accounts.'; end if;
  select * into v_e from employees where id = p_id for update;
  if not found then raise exception 'C92: Employee not found.'; end if;
  select id into v_role from roles where code = p_role_code;
  if v_role is null then raise exception 'C92: Choose a valid role.'; end if;
  if length(v_name) < 2 or length(v_name) > 80 then raise exception 'C92: Enter the employee''s full name.'; end if;
  if v_phone is not null and v_phone !~ '^\+265[0-9]{9}$' then
    raise exception 'C92: Enter the phone number as +265 followed by 9 digits.'; end if;
  select code into v_old_role from roles where id = v_e.role_id;
  if p_id = auth.uid() and (p_role_code <> v_old_role or not p_active) then
    raise exception 'C92: You cannot change your own role or deactivate yourself.'; end if;
  if v_old_role = 'admin' and v_e.is_active and (p_role_code <> 'admin' or not p_active)
     and not exists (select 1 from employees x join roles r on r.id = x.role_id
                     where r.code = 'admin' and x.is_active and x.id <> p_id) then
    raise exception 'C92: There must always be at least one active administrator.'; end if;
  update employees set full_name = v_name, phone = v_phone, role_id = v_role, is_active = p_active where id = p_id;
end $$;

-- Called by the server after it has created the sign-in account. Service role only.
create or replace function admin_create_employee(p_actor uuid, p_id uuid, p_name text, p_phone text, p_role_code text)
returns void
language plpgsql security definer set search_path = public as $$
declare v_role uuid; v_name text := trim(coalesce(p_name, '')); v_phone text := nullif(trim(coalesce(p_phone, '')), '');
begin
  if not exists (select 1 from employees e join role_permissions rp on rp.role_id = e.role_id
                 join permissions pm on pm.id = rp.permission_id
                 where e.id = p_actor and e.is_active and pm.code = 'admin.users') then
    raise exception 'C92: You cannot manage staff accounts.'; end if;
  select id into v_role from roles where code = p_role_code;
  if v_role is null then raise exception 'C92: Choose a valid role.'; end if;
  if length(v_name) < 2 or length(v_name) > 80 then raise exception 'C92: Enter the employee''s full name.'; end if;
  if v_phone is not null and v_phone !~ '^\+265[0-9]{9}$' then
    raise exception 'C92: Enter the phone number as +265 followed by 9 digits.'; end if;
  perform set_config('app.actor', p_actor::text, true);
  insert into employees (id, full_name, phone, role_id) values (p_id, v_name, v_phone, v_role);
end $$;

-- 5. Customer accounts (support view: no credentials, phone masked). ---------------------------------------
create or replace function admin_list_customers(p_q text default null, p_limit int default 50) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_q text := nullif(trim(coalesce(p_q, '')), '');
begin
  if not has_permission('admin.users') then raise exception 'C92: You cannot manage customer accounts.'; end if;
  return coalesce((select jsonb_agg(x order by x->>'created_at' desc) from (
    select jsonb_build_object('id', c.id, 'code', c.customer_code, 'nickname', c.nickname,
      'phone', regexp_replace(c.phone, '^(\+265[0-9]{1})[0-9]{5}([0-9]{3})$', '\1•••••\2'),
      'phone_verified', c.phone_verified, 'created_at', c.created_at,
      'locked', c.locked_until is not null and c.locked_until > now(), 'failed_attempts', c.failed_attempts,
      'orders', (select count(*) from orders o where o.customer_id = c.id)) as x
    from customers c
    where v_q is null or c.nickname ilike '%' || replace(replace(v_q, '%', ''), '_', '') || '%' or c.customer_code ilike v_q || '%'
    order by c.created_at desc limit least(greatest(coalesce(p_limit, 50), 1), 200)) s), '[]');
end $$;

create or replace function admin_unlock_customer(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not has_permission('admin.users') then raise exception 'C92: You cannot manage customer accounts.'; end if;
  update customers set failed_attempts = 0, locked_until = null where id = p_id;
  if not found then raise exception 'C92: Customer not found.'; end if;
  insert into audit_logs (actor_id, action, entity, entity_id) values (auth.uid(), 'customer.unlocked', 'customers', p_id::text);
end $$;

-- 6. Audit viewer. -------------------------------------------------------------------------------------------
create or replace function admin_audit(p_prefix text default null, p_limit int default 100, p_before bigint default null)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not has_permission('admin.audit') then raise exception 'C92: You cannot open the audit log.'; end if;
  return coalesce((select jsonb_agg(x order by (x->>'id')::bigint desc) from (
    select jsonb_build_object('id', a.id, 'at', a.created_at, 'actor', coalesce(e.full_name, 'System'), 'action', a.action,
      'entity', a.entity, 'entity_id', a.entity_id, 'before', a.before, 'after', a.after) as x
    from audit_logs a left join employees e on e.id = a.actor_id
    where (p_prefix is null or a.action like replace(replace(p_prefix, '%', ''), '_', '') || '%')
      and (p_before is null or a.id < p_before)
    order by a.id desc limit least(greatest(coalesce(p_limit, 100), 1), 200)) s), '[]');
end $$;

-- 7. Customer feedback and complaints. -------------------------------------------------------------------------
alter table customer_feedback add column if not exists handled_at timestamptz;
alter table customer_feedback add column if not exists handling_note text;
create unique index if not exists customer_feedback_one_per_order on customer_feedback (order_id) where order_id is not null;
drop policy if exists feedback_staff_update on customer_feedback;

create or replace function submit_feedback(p_customer uuid, p_order uuid, p_rating int, p_comment text) returns void
language plpgsql security definer set search_path = public as $$
declare v_o orders%rowtype; v_c text := nullif(trim(coalesce(p_comment, '')), '');
begin
  select * into v_o from orders where id = p_order and customer_id = p_customer;
  if not found then raise exception 'C92: Order not found.'; end if;
  if v_o.status not in ('served','delivered','completed') then
    raise exception 'C92: You can leave feedback once your order has arrived.'; end if;
  if p_rating is null or p_rating < 1 or p_rating > 5 then raise exception 'C92: Choose a rating from 1 to 5.'; end if;
  if length(coalesce(v_c, '')) > 500 then raise exception 'C92: Your comment is too long.'; end if;
  begin
    insert into customer_feedback (order_id, customer_id, rating, comment, is_complaint)
      values (p_order, p_customer, p_rating, v_c, p_rating <= 2);
  exception when unique_violation then
    raise exception 'C92: You have already sent feedback for this order.';
  end;
end $$;
revoke execute on function submit_feedback(uuid, uuid, int, text) from public, anon, authenticated;
grant execute on function submit_feedback(uuid, uuid, int, text) to service_role;

create or replace function handle_feedback(p_id uuid, p_note text) returns void
language plpgsql security definer set search_path = public as $$
declare v_note text := nullif(trim(coalesce(p_note, '')), '');
begin
  if not has_permission('feedback.handle') then raise exception 'C92: You cannot handle feedback.'; end if;
  if v_note is null then raise exception 'C92: Write what was done about it.'; end if;
  if length(v_note) > 500 then raise exception 'C92: The note is too long.'; end if;
  update customer_feedback set handled_by = auth.uid(), handled_at = now(), handling_note = v_note
    where id = p_id and handled_at is null;
  if not found then raise exception 'C92: This feedback was already handled.'; end if;
  insert into audit_logs (actor_id, action, entity, entity_id, after)
    values (auth.uid(), 'feedback.handled', 'customer_feedback', p_id::text, jsonb_build_object('note', v_note));
end $$;

-- 8. Reassign a dine-in order to another waiter. ------------------------------------------------------------------------
create or replace function reassign_order(p_order uuid, p_waiter uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v_o orders%rowtype;
begin
  if not has_permission('orders.assign') then raise exception 'C92: You cannot reassign orders.'; end if;
  select * into v_o from orders where id = p_order for update;
  if not found or v_o.type <> 'dine_in' then raise exception 'C92: Dine-in order not found.'; end if;
  if v_o.status in ('completed','cancelled') then raise exception 'C92: This order is already finished.'; end if;
  if not exists (select 1 from employees e join roles r on r.id = e.role_id where e.id = p_waiter and e.is_active and r.code = 'waiter') then
    raise exception 'C92: That person is not an active waiter.'; end if;
  if v_o.assigned_waiter_id is not distinct from p_waiter then raise exception 'C92: This waiter already has the order.'; end if;
  update orders set assigned_waiter_id = p_waiter where id = p_order;
  insert into audit_logs (actor_id, action, entity, entity_id, before, after)
    values (auth.uid(), 'order.reassigned', 'orders', p_order::text,
            jsonb_build_object('waiter', v_o.assigned_waiter_id), jsonb_build_object('waiter', p_waiter, 'order', v_o.order_number));
  insert into notifications (kind, order_id, target_employee_id, payload)
    values ('waiter_assignment', p_order, p_waiter, jsonb_build_object('order_number', v_o.order_number, 'event', 'reassigned'));
end $$;

-- 9. Operations overview for supervisors and managers. --------------------------------------------------------------------
create or replace function ops_overview() returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_role text := current_role_code();
  v_th jsonb; v_day timestamptz := date_trunc('day', now() at time zone 'Africa/Blantyre') at time zone 'Africa/Blantyre';
  v_counts jsonb; v_delayed jsonb; v_waiters jsonb; v_stations jsonb; v_deliv jsonb; v_activity jsonb; v_fb jsonb; v_complaints jsonb;
begin
  if v_role is null or v_role not in ('supervisor','manager','admin') then
    raise exception 'C92: You cannot open the operations overview.'; end if;
  v_th := '{"pending":5,"received":5,"confirmed":5,"preparing":25,"ready":10,"out_for_delivery":45}'::jsonb
          || coalesce((select value from restaurant_settings where key = 'delay_thresholds'), '{}'::jsonb);

  select coalesce(jsonb_object_agg(status, n), '{}') into v_counts from (
    select status, count(*) n from orders where status in ('pending','received','confirmed','preparing','ready','out_for_delivery') group by status) s;

  select coalesce(jsonb_agg(x order by (x->>'minutes')::int desc), '[]') into v_delayed from (
    select jsonb_build_object('id', o.id, 'order_number', o.order_number, 'status', o.status, 'type', o.type,
      'table', t.label, 'minutes', floor(m.mins)::int, 'limit', (v_th->>(o.status::text))::int,
      'waiter', w.full_name, 'waiter_id', o.assigned_waiter_id) x
    from orders o
    left join tables t on t.id = o.table_id left join employees w on w.id = o.assigned_waiter_id
    cross join lateral (select extract(epoch from now() - coalesce(
        (select max(h.changed_at) from order_status_history h where h.order_id = o.id and h.to_status = o.status), o.created_at)) / 60 as mins) m
    where v_th ? (o.status::text) and m.mins > (v_th->>(o.status::text))::numeric) s;

  select coalesce(jsonb_agg(x order by x->>'name'), '[]') into v_waiters from (
    select jsonb_build_object('id', e.id, 'name', e.full_name,
      'active_orders', (select count(*) from orders o where o.assigned_waiter_id = e.id and o.status not in ('completed','cancelled')),
      'served_today', (select count(*) from order_status_history h join orders o on o.id = h.order_id
                       where h.changed_by = e.id and h.to_status = 'served' and h.changed_at >= v_day),
      'avg_serve_minutes', (select round(avg(extract(epoch from h.changed_at - r.changed_at) / 60)::numeric, 1)
                            from order_status_history h
                            join order_status_history r on r.order_id = h.order_id and r.to_status = 'ready'
                            where h.changed_by = e.id and h.to_status = 'served' and h.changed_at >= v_day and r.changed_at <= h.changed_at)) x
    from employees e join roles r on r.id = e.role_id where r.code = 'waiter' and e.is_active) s;

  select coalesce(jsonb_object_agg(station, n), '{}') into v_stations from (
    select i.station, count(*) n from order_items i join orders o on o.id = i.order_id
    where o.status in ('confirmed','preparing') and i.status in ('pending','preparing') group by i.station) s;

  select jsonb_build_object(
    'active', (select count(*) from orders where type = 'delivery' and status in ('confirmed','preparing','ready','out_for_delivery')),
    'delivered_today', (select count(*) from delivery_assignments where status = 'delivered' and delivered_at >= v_day),
    'avg_delivery_minutes', (select round(avg(extract(epoch from delivered_at - picked_up_at) / 60)::numeric, 1)
                             from delivery_assignments where status = 'delivered' and delivered_at >= v_day and picked_up_at is not null),
    'failed_today', (select count(*) from delivery_assignments where status = 'failed' and assigned_at >= v_day),
    'unassigned', (select count(*) from orders o where o.type = 'delivery' and o.status in ('confirmed','preparing','ready')
                   and not exists (select 1 from delivery_assignments a where a.order_id = o.id and a.status in ('assigned','accepted','picked_up')))
  ) into v_deliv;

  select coalesce(jsonb_agg(x order by (x->>'id')::bigint desc), '[]') into v_activity from (
    select jsonb_build_object('id', h.id, 'at', h.changed_at, 'order_number', o.order_number, 'to_status', h.to_status,
      'by', coalesce(e.full_name, case when h.changed_by is null then 'Customer or system' end), 'note', h.note) x
    from order_status_history h join orders o on o.id = h.order_id left join employees e on e.id = h.changed_by
    order by h.id desc limit 15) s;

  select jsonb_build_object('count', count(*), 'average', round(avg(rating)::numeric, 2),
         'complaints', count(*) filter (where is_complaint))
    into v_fb from customer_feedback where created_at > now() - interval '30 days';

  select coalesce(jsonb_agg(x order by x->>'created_at' desc), '[]') into v_complaints from (
    select jsonb_build_object('id', f.id, 'rating', f.rating, 'comment', f.comment, 'created_at', f.created_at,
      'order_number', o.order_number, 'customer', c.nickname, 'handled', f.handled_at is not null,
      'handling_note', f.handling_note) x
    from customer_feedback f left join orders o on o.id = f.order_id left join customers c on c.id = f.customer_id
    where f.is_complaint order by f.created_at desc limit 20) s;

  return jsonb_build_object('counts', v_counts, 'delayed', v_delayed, 'waiters', v_waiters, 'stations', v_stations,
    'deliveries', v_deliv, 'activity', v_activity, 'feedback', v_fb, 'complaints', v_complaints, 'thresholds', v_th);
end $$;

revoke execute on function admin_list_employees(), admin_set_employee(uuid, text, boolean, text, text),
  admin_list_customers(text, int), admin_unlock_customer(uuid), admin_audit(text, int, bigint), handle_feedback(uuid, text),
  reassign_order(uuid, uuid), ops_overview() from public, anon;
grant execute on function admin_list_employees(), admin_set_employee(uuid, text, boolean, text, text),
  admin_list_customers(text, int), admin_unlock_customer(uuid), admin_audit(text, int, bigint), handle_feedback(uuid, text),
  reassign_order(uuid, uuid), ops_overview() to authenticated, service_role;
revoke execute on function admin_create_employee(uuid, uuid, text, text, text) from public, anon, authenticated;
grant execute on function admin_create_employee(uuid, uuid, text, text, text) to service_role;
