-- Phase 13: management reports and analytics.
-- One read-only function returns everything the reports page and the CSV exports need, for a date range
-- in Cafe 92 local time (Africa/Blantyre). It needs the reports.view permission (supervisor, manager,
-- finance, admin) and never changes business data (it only builds two temporary work tables that vanish at commit).

create index if not exists order_status_history_order_idx on order_status_history (order_id, to_status, changed_at);
create index if not exists orders_created_idx on orders (created_at);
create index if not exists payments_verified_idx on payments (verified_at) where status = 'verified';

create or replace function analytics_report(p_from date, p_to date) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  tz constant text := 'Africa/Blantyre';
  v_from timestamptz; v_to timestamptz;
  v_totals jsonb; v_daily jsonb; v_hours jsonb; v_meals jsonb; v_drinks jsonb; v_cats jsonb;
  v_waiters jsonb; v_riders jsonb; v_pay jsonb; v_cust jsonb; v_fb jsonb; v_types jsonb;
begin
  if not has_permission('reports.view') then raise exception 'C92: You cannot open reports.'; end if;
  if p_from is null or p_to is null then raise exception 'C92: Choose a start and an end date.'; end if;
  if p_to < p_from then raise exception 'C92: The end date cannot be before the start date.'; end if;
  if p_to - p_from > 365 then raise exception 'C92: Choose a period of one year or less.'; end if;
  v_from := p_from::timestamp at time zone tz;
  v_to := (p_to + 1)::timestamp at time zone tz;

  -- Orders created in the period, with the stage times we report on.
  create temp table _ar_orders on commit drop as
  select o.id, o.type, o.status, o.total, o.customer_id, o.assigned_waiter_id, o.created_at,
         (select min(h.changed_at) from order_status_history h where h.order_id = o.id and h.to_status = 'preparing') as preparing_at,
         (select min(h.changed_at) from order_status_history h where h.order_id = o.id and h.to_status = 'ready') as ready_at,
         (select min(h.changed_at) from order_status_history h where h.order_id = o.id and h.to_status = 'served') as served_at
    from orders o where o.created_at >= v_from and o.created_at < v_to;

  create temp table _ar_pay on commit drop as
  select p.id, p.order_id, p.method, p.amount, p.verified_at from payments p
   where p.status in ('verified','refunded') and p.verified_at >= v_from and p.verified_at < v_to;

  select jsonb_build_object(
    'received', count(*) filter (where status <> 'cancelled'),
    'completed', count(*) filter (where status in ('served','delivered','completed')),
    'cancelled', count(*) filter (where status = 'cancelled'),
    'in_progress', count(*) filter (where status in ('pending','received','confirmed','preparing','ready','out_for_delivery')),
    'avg_order_value', coalesce(round(avg(total) filter (where status <> 'cancelled'), 0), 0),
    'avg_prep_minutes', round((avg(extract(epoch from ready_at - preparing_at)) filter (where ready_at > preparing_at) / 60)::numeric, 1),
    'avg_serve_minutes', round((avg(extract(epoch from served_at - created_at)) filter (where type = 'dine_in' and served_at > created_at) / 60)::numeric, 1)
  ) into v_totals from _ar_orders;

  v_totals := v_totals || jsonb_build_object(
    'open_now', (select count(*) from orders where status in ('pending','received','confirmed','preparing','ready','out_for_delivery')),
    'revenue', (select coalesce(sum(amount), 0) from _ar_pay),
    'payments', (select count(*) from _ar_pay),
    'refunds', (select coalesce(sum(t.amount), 0) from payment_transactions t where t.kind = 'refund' and t.created_at >= v_from and t.created_at < v_to),
    'unpaid_served', (select count(*) from _ar_orders where status in ('served','delivered','completed') and not exists (select 1 from payments p where p.order_id = _ar_orders.id and p.status in ('verified','refunded'))),
    'avg_delivery_minutes', (select round((avg(extract(epoch from a.delivered_at - a.picked_up_at)) / 60)::numeric, 1)
                               from delivery_assignments a where a.status = 'delivered' and a.delivered_at >= v_from and a.delivered_at < v_to and a.picked_up_at is not null and a.delivered_at > a.picked_up_at));
  v_totals := v_totals || jsonb_build_object('net_revenue', (v_totals->>'revenue')::numeric - (v_totals->>'refunds')::numeric);

  select coalesce(jsonb_object_agg(type, n), '{}') into v_types from (select type, count(*) n from _ar_orders where status <> 'cancelled' group by type) s;

  select coalesce(jsonb_agg(jsonb_build_object('day', d::date, 'orders', coalesce(o.n, 0), 'revenue', coalesce(r.a, 0), 'new_customers', coalesce(c.n, 0)) order by d), '[]') into v_daily
    from generate_series(p_from, p_to, interval '1 day') d
    left join (select (created_at at time zone tz)::date as dy, count(*) n from _ar_orders where status <> 'cancelled' group by 1) o on o.dy = d::date
    left join (select (verified_at at time zone tz)::date as dy, sum(amount) a from _ar_pay group by 1) r on r.dy = d::date
    left join (select (created_at at time zone tz)::date as dy, count(*) n from customers where created_at >= v_from and created_at < v_to group by 1) c on c.dy = d::date;

  select coalesce(jsonb_agg(coalesce(x.n, 0) order by h), '[]') into v_hours
    from generate_series(0, 23) h
    left join (select extract(hour from created_at at time zone tz)::int as hr, count(*) n from _ar_orders where status <> 'cancelled' group by 1) x on x.hr = h;

  select coalesce(jsonb_agg(jsonb_build_object('name', name, 'quantity', q, 'revenue', rev) order by q desc, rev desc), '[]') into v_meals from (
    select max(i.item_name) name, sum(i.quantity) q, sum(i.unit_price * i.quantity) rev from order_items i join _ar_orders o on o.id = i.order_id
     where o.status <> 'cancelled' and i.status <> 'cancelled' and i.station = 'kitchen' group by i.menu_item_id order by 2 desc, 3 desc limit 10) s;
  select coalesce(jsonb_agg(jsonb_build_object('name', name, 'quantity', q, 'revenue', rev) order by q desc, rev desc), '[]') into v_drinks from (
    select max(i.item_name) name, sum(i.quantity) q, sum(i.unit_price * i.quantity) rev from order_items i join _ar_orders o on o.id = i.order_id
     where o.status <> 'cancelled' and i.status <> 'cancelled' and i.station = 'bar' group by i.menu_item_id order by 2 desc, 3 desc limit 10) s;
  select coalesce(jsonb_agg(jsonb_build_object('category', category, 'quantity', q, 'revenue', rev) order by rev desc), '[]') into v_cats from (
    select coalesce(c.name, 'Other') category, sum(i.quantity) q, sum(i.unit_price * i.quantity) rev
      from order_items i join _ar_orders o on o.id = i.order_id
      left join menu_items m on m.id = i.menu_item_id left join menu_categories c on c.id = m.category_id
     where o.status <> 'cancelled' and i.status <> 'cancelled' group by 1) s;

  select jsonb_build_object(
    'new_customers', (select count(*) from customers where created_at >= v_from and created_at < v_to),
    'ordering_customers', count(distinct customer_id),
    'returning_customers', count(distinct customer_id) filter (where exists (select 1 from orders p where p.customer_id = _ar_orders.customer_id and p.created_at < v_from and p.status <> 'cancelled')),
    'repeat_in_period', (select count(*) from (select customer_id from _ar_orders where status <> 'cancelled' group by customer_id having count(*) > 1) z))
    into v_cust from _ar_orders where status <> 'cancelled';

  select coalesce(jsonb_agg(jsonb_build_object('id', e.id, 'name', e.full_name, 'orders', s.n, 'served', s.served, 'sales', s.sales, 'avg_serve_minutes', s.avg_min) order by s.n desc), '[]') into v_waiters from (
    select assigned_waiter_id id, count(*) n, count(*) filter (where status in ('served','completed')) served, coalesce(sum(total), 0) sales,
           round((avg(extract(epoch from served_at - created_at)) filter (where served_at > created_at) / 60)::numeric, 1) avg_min
      from _ar_orders where assigned_waiter_id is not null and status <> 'cancelled' and type = 'dine_in' group by 1) s join employees e on e.id = s.id;

  select coalesce(jsonb_agg(jsonb_build_object('id', e.id, 'name', e.full_name, 'assigned', s.n, 'delivered', s.delivered, 'failed', s.failed, 'avg_minutes', s.avg_min) order by s.delivered desc, s.n desc), '[]') into v_riders from (
    select a.rider_id id, count(*) n, count(*) filter (where a.status = 'delivered') delivered, count(*) filter (where a.status = 'failed') failed,
           round((avg(extract(epoch from a.delivered_at - a.picked_up_at)) filter (where a.status = 'delivered' and a.delivered_at > a.picked_up_at) / 60)::numeric, 1) avg_min
      from delivery_assignments a where a.assigned_at >= v_from and a.assigned_at < v_to group by 1) s join employees e on e.id = s.id;

  select jsonb_build_object(
    'by_method', (select coalesce(jsonb_agg(jsonb_build_object('method', method, 'amount', a, 'count', n) order by a desc), '[]') from (select method, sum(amount) a, count(*) n from _ar_pay group by 1) m),
    'failed', (select count(*) from payments p where p.status = 'failed' and p.created_at >= v_from and p.created_at < v_to),
    'waiting_amount', (select coalesce(sum(p.amount), 0) from payments p join orders o on o.id = p.order_id where p.status in ('pending','awaiting_verification') and o.status <> 'cancelled'),
    'waiting_count', (select count(*) from payments p join orders o on o.id = p.order_id where p.status in ('pending','awaiting_verification') and o.status <> 'cancelled'))
    into v_pay;

  select jsonb_build_object('count', count(*), 'average', round(avg(rating)::numeric, 2), 'complaints', count(*) filter (where rating <= 2)) into v_fb
    from customer_feedback where created_at >= v_from and created_at < v_to;

  return jsonb_build_object('from', p_from, 'to', p_to, 'totals', v_totals, 'by_type', v_types, 'daily', v_daily, 'hours', v_hours,
    'meals', v_meals, 'drinks', v_drinks, 'categories', v_cats, 'customers', coalesce(v_cust, '{}'::jsonb),
    'waiters', v_waiters, 'riders', v_riders, 'payments', v_pay, 'feedback', v_fb);
end $$;

revoke execute on function analytics_report(date, date) from public, anon;
grant execute on function analytics_report(date, date) to authenticated;

-- Refund fix. A refunded payment used to drop out of "confirmed" money and then be subtracted again as a refund,
-- so a same-period refund was counted twice in the sales summary. Confirmed money now includes payments that were
-- later refunded, and refunds are subtracted once.
create or replace function finance_summary(p_range text default 'today') returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_tz constant text := 'Africa/Blantyre';
  v_local timestamp := now() at time zone 'Africa/Blantyre';
  v_from timestamptz; v_to timestamptz := now() + interval '1 second';
  v_day timestamptz := date_trunc('day', v_local) at time zone 'Africa/Blantyre';
  v_week timestamptz := date_trunc('week', v_local) at time zone 'Africa/Blantyre';
  v_month timestamptz := date_trunc('month', v_local) at time zone 'Africa/Blantyre';
  v_collected numeric; v_orders int; v_methods jsonb; v_types jsonb; v_cats jsonb; v_fees numeric; v_disc numeric;
  v_refunds numeric; v_pending numeric; v_pending_n int; v_exp numeric; v_exp_unapproved int;
  v_item_rev numeric; v_costed_rev numeric; v_cost numeric;
begin
  if not has_permission('finance.manage') and not has_permission('reports.view') then
    raise exception 'C92: You cannot open the finance summary.'; end if;
  if p_range not in ('today','week','month') then raise exception 'C92: That range is not valid.'; end if;
  v_from := case p_range when 'today' then v_day when 'week' then v_week else v_month end;

  create temp table if not exists _fs_pay (id uuid, order_id uuid, method payment_method, amount numeric) on commit drop;
  delete from _fs_pay;
  insert into _fs_pay select p.id, p.order_id, p.method, p.amount from payments p
    where p.status in ('verified','refunded') and p.verified_at >= v_from and p.verified_at < v_to;

  select coalesce(sum(amount),0), count(*) into v_collected, v_orders from _fs_pay;
  select coalesce(jsonb_object_agg(method, a), '{}') into v_methods from (select method, sum(amount) a from _fs_pay group by method) s;
  select coalesce(jsonb_object_agg(type, a), '{}') into v_types from (
    select o.type, sum(f.amount) a from _fs_pay f join orders o on o.id = f.order_id group by o.type) s;
  select coalesce(sum(o.delivery_fee),0), coalesce(sum(o.discount),0) into v_fees, v_disc
    from _fs_pay f join orders o on o.id = f.order_id;
  select coalesce(sum(t.amount),0) into v_refunds from payment_transactions t
    where t.kind = 'refund' and t.created_at >= v_from and t.created_at < v_to;
  select coalesce(sum(p.amount),0), count(*) into v_pending, v_pending_n from payments p join orders o on o.id = p.order_id
    where p.status in ('pending','awaiting_verification') and o.status <> 'cancelled';
  select coalesce(sum(amount),0), count(*) filter (where approved_by is null) into v_exp, v_exp_unapproved from expenses
    where incurred_on >= (v_from at time zone v_tz)::date;

  select coalesce(jsonb_agg(jsonb_build_object('category', category, 'amount', a) order by a desc), '[]') into v_cats from (
    select coalesce(c.name, 'Other') category, sum(i.unit_price * i.quantity) a
    from _fs_pay f join order_items i on i.order_id = f.order_id and i.status <> 'cancelled'
    left join menu_items m on m.id = i.menu_item_id left join menu_categories c on c.id = m.category_id
    group by 1) s;

  select coalesce(sum(i.unit_price * i.quantity),0),
         coalesce(sum(i.unit_price * i.quantity) filter (where m.cost_price is not null),0),
         coalesce(sum(m.cost_price * i.quantity) filter (where m.cost_price is not null),0)
    into v_item_rev, v_costed_rev, v_cost
    from _fs_pay f join order_items i on i.order_id = f.order_id and i.status <> 'cancelled'
    left join menu_items m on m.id = i.menu_item_id;

  return jsonb_build_object(
    'range', p_range, 'from', v_from,
    'sales_today', (select coalesce(sum(amount),0) from payments where status in ('verified','refunded') and verified_at >= v_day),
    'sales_week',  (select coalesce(sum(amount),0) from payments where status in ('verified','refunded') and verified_at >= v_week),
    'sales_month', (select coalesce(sum(amount),0) from payments where status in ('verified','refunded') and verified_at >= v_month),
    'collected', v_collected, 'payments', v_orders, 'by_method', v_methods, 'by_type', v_types, 'by_category', v_cats,
    'delivery_charges', v_fees, 'discounts', v_disc, 'refunds', v_refunds,
    'pending_amount', v_pending, 'pending_count', v_pending_n,
    'expenses', v_exp, 'expenses_unapproved', v_exp_unapproved,
    'item_sales', v_item_rev, 'costed_item_sales', v_costed_rev, 'item_cost', v_cost,
    'gross_profit', v_costed_rev - v_cost,
    'net_after_expenses', v_collected - v_refunds - v_exp);
end $$;
