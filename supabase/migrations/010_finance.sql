-- Phase 10: finance.
-- Money is recorded manually for now (cash, Airtel Money, TNM Mpamba, bank transfer), but every step goes through
-- database functions so a payment gateway can call the same functions later.
-- Rules enforced here, not in the browser:
--   * an electronic payment is only "verified" with a transaction reference AND a named verifier;
--   * a reference can be used once (two orders cannot claim the same mobile-money transaction);
--   * cash needs no reference, but still needs a named officer;
--   * only a manager can refund; nobody can edit payments, transactions, expenses or the audit log directly;
--   * every step writes a payment_transactions row and an audit_logs row.

alter table payments add column if not exists note text;

-- 1. No direct writes any more. ---------------------------------------------------------------
drop policy if exists payments_finance on payments;
create policy payments_finance_read on payments for select using (has_permission('finance.manage'));
drop policy if exists payment_tx_finance on payment_transactions;
create policy payment_tx_finance_read on payment_transactions for select using (has_permission('finance.manage'));
drop policy if exists expenses_finance on expenses;
create policy expenses_finance_read on expenses for select using (has_permission('finance.manage') or has_permission('reports.view'));

-- A mobile-money / bank reference may back only one live payment.
create unique index if not exists payments_reference_once
  on payments (method, lower(reference))
  where reference is not null and status in ('awaiting_verification','verified');

-- 2. Keep the order's payment fields in step with its latest payment. ----------------------------
create or replace function sync_order_payment() returns trigger
language plpgsql security definer set search_path = public as $$
declare v payments%rowtype;
begin
  select * into v from payments where order_id = new.order_id order by created_at desc, id desc limit 1;
  update orders set payment_status = v.status, payment_method = v.method where id = new.order_id;
  return new;
end $$;
drop trigger if exists payments_sync_order on payments;
create trigger payments_sync_order after insert or update of status, method on payments
  for each row execute function sync_order_payment();

-- A cancelled order can no longer be paid: open payments are closed. (Verified ones show up as "refund due".)
create or replace function close_payments_on_cancel() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  update payments set status = 'failed', note = coalesce(note, 'Order cancelled')
    where order_id = new.id and status in ('pending','awaiting_verification');
  return null;
end $$;
drop trigger if exists history_close_payments on order_status_history;
drop trigger if exists orders_close_payments on orders;
create trigger orders_close_payments after update of status on orders
  for each row when (new.status = 'cancelled' and old.status is distinct from 'cancelled')
  execute function close_payments_on_cancel();

-- 3. Customer: "I have paid, my reference is ...". Server only (service role). --------------------
create or replace function submit_payment_reference(p_customer uuid, p_order uuid, p_reference text) returns void
language plpgsql security definer set search_path = public as $$
declare v_o orders%rowtype; v_p payments%rowtype; v_ref text := trim(coalesce(p_reference, ''));
begin
  select * into v_o from orders where id = p_order and customer_id = p_customer;
  if not found then raise exception 'C92: Order not found.'; end if;
  if v_o.status = 'cancelled' then raise exception 'C92: This order was cancelled.'; end if;
  if v_o.payment_method = 'cash' then raise exception 'C92: Cash orders are paid in person.'; end if;
  if length(v_ref) < 6 or length(v_ref) > 40 or v_ref !~ '^[A-Za-z0-9._ -]+$' then
    raise exception 'C92: Enter the transaction reference from your payment message (6 to 40 letters and numbers).'; end if;
  select * into v_p from payments where order_id = p_order order by created_at desc, id desc limit 1 for update;
  if not found then raise exception 'C92: There is no payment to confirm for this order.'; end if;
  if v_p.status = 'verified' or v_p.status = 'refunded' then raise exception 'C92: This order is already paid.'; end if;
  begin
    if v_p.status = 'failed' then
      insert into payments (order_id, method, amount, status, reference)
        values (p_order, v_o.payment_method, v_o.total, 'awaiting_verification', v_ref);
    else
      update payments set status = 'awaiting_verification', reference = v_ref where id = v_p.id;
    end if;
  exception when unique_violation then
    raise exception 'C92: That reference has already been used. Please check it and try again.';
  end;
  insert into notifications (kind, order_id, target_role_id, payload)
    values ('payment_confirmed', p_order, (select id from roles where code = 'finance'),
            jsonb_build_object('order_number', v_o.order_number, 'event', 'awaiting_verification'));
end $$;
revoke execute on function submit_payment_reference(uuid, uuid, text) from public, anon, authenticated;
grant execute on function submit_payment_reference(uuid, uuid, text) to service_role;

-- 4. Finance: confirm, reject, refund. -----------------------------------------------------------
create or replace function confirm_payment(p_payment uuid, p_method payment_method default null,
                                           p_reference text default null, p_note text default null) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_p payments%rowtype; v_o orders%rowtype; v_method payment_method;
  v_ref text := nullif(trim(coalesce(p_reference, '')), '');
  v_note text := nullif(trim(coalesce(p_note, '')), '');
begin
  if not has_permission('finance.manage') then raise exception 'C92: You cannot confirm payments.'; end if;
  select * into v_p from payments where id = p_payment for update;
  if not found then raise exception 'C92: Payment not found.'; end if;
  if v_p.status not in ('pending','awaiting_verification') then
    raise exception 'C92: This payment is already %.', v_p.status; end if;
  select * into v_o from orders where id = v_p.order_id;
  if v_o.status = 'cancelled' then raise exception 'C92: This order was cancelled.'; end if;
  v_method := coalesce(p_method, v_p.method);
  if length(coalesce(v_note,'')) > 300 then raise exception 'C92: The note is too long.'; end if;
  if v_method = 'cash' then
    v_ref := null;
  else
    v_ref := coalesce(v_ref, v_p.reference);
    if v_ref is null or length(v_ref) < 6 or length(v_ref) > 40 or v_ref !~ '^[A-Za-z0-9._ -]+$' then
      raise exception 'C92: Enter the transaction reference from the payment message or bank statement. Electronic payments cannot be confirmed without it.';
    end if;
  end if;
  begin
    update payments set method = v_method, reference = v_ref, status = 'verified',
           verified_by = auth.uid(), verified_at = now(), note = coalesce(v_note, note)
     where id = v_p.id;
  exception when unique_violation then
    raise exception 'C92: That reference is already linked to another payment.';
  end;
  insert into payment_transactions (payment_id, kind, amount, gateway, gateway_payload)
    values (v_p.id, 'charge', v_p.amount, 'manual',
            jsonb_build_object('method', v_method, 'reference', v_ref, 'verified_by', auth.uid(), 'note', v_note));
  insert into audit_logs (actor_id, action, entity, entity_id, before, after)
    values (auth.uid(), 'payment.confirmed', 'payment', v_p.id::text,
            jsonb_build_object('status', v_p.status, 'method', v_p.method),
            jsonb_build_object('status', 'verified', 'method', v_method, 'reference', v_ref, 'order', v_o.order_number));
  insert into notifications (kind, order_id, target_employee_id, target_role_id, payload)
    values ('payment_confirmed', v_o.id, v_o.assigned_waiter_id,
            case when v_o.assigned_waiter_id is null then (select id from roles
                   where code = case v_o.type when 'dine_in' then 'waiter' else 'supervisor' end) end,
            jsonb_build_object('order_number', v_o.order_number, 'event', 'verified'));
end $$;

create or replace function reject_payment(p_payment uuid, p_reason text) returns void
language plpgsql security definer set search_path = public as $$
declare v_p payments%rowtype; v_reason text := nullif(trim(coalesce(p_reason, '')), '');
begin
  if not has_permission('finance.manage') then raise exception 'C92: You cannot reject payments.'; end if;
  if v_reason is null then raise exception 'C92: Please give a reason.'; end if;
  if length(v_reason) > 300 then raise exception 'C92: The reason is too long.'; end if;
  select * into v_p from payments where id = p_payment for update;
  if not found then raise exception 'C92: Payment not found.'; end if;
  if v_p.status not in ('pending','awaiting_verification') then
    raise exception 'C92: This payment is already %.', v_p.status; end if;
  update payments set status = 'failed', note = v_reason where id = v_p.id;
  insert into payment_transactions (payment_id, kind, amount, gateway, gateway_payload)
    values (v_p.id, 'rejected', v_p.amount, 'manual', jsonb_build_object('reason', v_reason, 'by', auth.uid(), 'reference', v_p.reference));
  insert into audit_logs (actor_id, action, entity, entity_id, before, after)
    values (auth.uid(), 'payment.rejected', 'payment', v_p.id::text,
            jsonb_build_object('status', v_p.status), jsonb_build_object('status', 'failed', 'reason', v_reason));
end $$;

create or replace function refund_payment(p_payment uuid, p_reason text) returns void
language plpgsql security definer set search_path = public as $$
declare v_p payments%rowtype; v_reason text := nullif(trim(coalesce(p_reason, '')), '');
begin
  if current_role_code() is distinct from 'manager' then raise exception 'C92: Only a manager can approve refunds.'; end if;
  if v_reason is null then raise exception 'C92: Please give a reason for the refund.'; end if;
  if length(v_reason) > 300 then raise exception 'C92: The reason is too long.'; end if;
  select * into v_p from payments where id = p_payment for update;
  if not found then raise exception 'C92: Payment not found.'; end if;
  if v_p.status <> 'verified' then raise exception 'C92: Only a confirmed payment can be refunded.'; end if;
  update payments set status = 'refunded', note = v_reason where id = v_p.id;
  insert into payment_transactions (payment_id, kind, amount, gateway, gateway_payload)
    values (v_p.id, 'refund', v_p.amount, 'manual', jsonb_build_object('reason', v_reason, 'by', auth.uid()));
  insert into audit_logs (actor_id, action, entity, entity_id, before, after)
    values (auth.uid(), 'payment.refunded', 'payment', v_p.id::text,
            jsonb_build_object('status', 'verified'), jsonb_build_object('status', 'refunded', 'reason', v_reason));
end $$;

-- 5. Expenses. ---------------------------------------------------------------------------------
create or replace function record_expense(p_description text, p_category text, p_amount numeric, p_incurred_on date default null)
returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_desc text := trim(coalesce(p_description, '')); v_cat text := nullif(trim(coalesce(p_category, '')), '');
  v_on date := coalesce(p_incurred_on, (now() at time zone 'Africa/Blantyre')::date);
  v_id uuid;
begin
  if not has_permission('finance.manage') then raise exception 'C92: You cannot record expenses.'; end if;
  if length(v_desc) < 3 or length(v_desc) > 200 then raise exception 'C92: Describe the expense (3 to 200 characters).'; end if;
  if length(coalesce(v_cat,'')) > 60 then raise exception 'C92: The category is too long.'; end if;
  if p_amount is null or p_amount <= 0 or p_amount > 100000000 then raise exception 'C92: Enter a valid amount.'; end if;
  if v_on > (now() at time zone 'Africa/Blantyre')::date or v_on < (now() at time zone 'Africa/Blantyre')::date - 366 then
    raise exception 'C92: The date must be within the last year and not in the future.'; end if;
  insert into expenses (description, category, amount, recorded_by, approved_by, incurred_on)
    values (v_desc, v_cat, p_amount, auth.uid(), case when current_role_code() = 'manager' then auth.uid() end, v_on)
    returning id into v_id;
  insert into audit_logs (actor_id, action, entity, entity_id, after)
    values (auth.uid(), 'expense.recorded', 'expense', v_id::text,
            jsonb_build_object('description', v_desc, 'amount', p_amount, 'category', v_cat));
  return v_id;
end $$;

create or replace function approve_expense(p_expense uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v expenses%rowtype;
begin
  if current_role_code() is distinct from 'manager' then raise exception 'C92: Only a manager can approve expenses.'; end if;
  select * into v from expenses where id = p_expense for update;
  if not found then raise exception 'C92: Expense not found.'; end if;
  if v.approved_by is not null then raise exception 'C92: This expense is already approved.'; end if;
  update expenses set approved_by = auth.uid() where id = v.id;
  insert into audit_logs (actor_id, action, entity, entity_id, after)
    values (auth.uid(), 'expense.approved', 'expense', v.id::text, jsonb_build_object('amount', v.amount));
end $$;

-- 6. What finance needs to act on. -------------------------------------------------------------------
create or replace function finance_board() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_awaiting jsonb; v_due jsonb; v_refund jsonb; v_recent jsonb; v_exp jsonb; v_upcoming int;
begin
  if not has_permission('finance.manage') then raise exception 'C92: You cannot open the finance page.'; end if;

  select coalesce(jsonb_agg(x order by x->>'submitted_at'), '[]') into v_awaiting from (
    select jsonb_build_object('payment_id', p.id, 'order_number', o.order_number, 'method', p.method, 'reference', p.reference,
      'amount', p.amount, 'order_status', o.status, 'type', o.type, 'customer', o.customer_nickname, 'submitted_at', p.created_at) x
    from payments p join orders o on o.id = p.order_id where p.status = 'awaiting_verification') s;

  -- Service has been given (served / delivered / completed) but no payment is recorded yet.
  select coalesce(jsonb_agg(x order by x->>'created_at'), '[]') into v_due from (
    select jsonb_build_object('payment_id', p.id, 'order_number', o.order_number, 'method', p.method, 'amount', p.amount,
      'order_status', o.status, 'type', o.type, 'customer', o.customer_nickname, 'created_at', o.created_at) x
    from payments p join orders o on o.id = p.order_id
    where p.status = 'pending' and o.status in ('served','delivered','completed')) s;

  select count(*) into v_upcoming from payments p join orders o on o.id = p.order_id
    where p.status in ('pending','awaiting_verification') and o.status in ('pending','received','confirmed','preparing','ready','out_for_delivery');

  select coalesce(jsonb_agg(x order by x->>'created_at'), '[]') into v_refund from (
    select jsonb_build_object('payment_id', p.id, 'order_number', o.order_number, 'method', p.method, 'amount', p.amount,
      'reference', p.reference, 'created_at', o.created_at) x
    from payments p join orders o on o.id = p.order_id where o.status = 'cancelled' and p.status = 'verified') s;

  select coalesce(jsonb_agg(x order by (x->>'at') desc), '[]') into v_recent from (
    select jsonb_build_object('kind', t.kind, 'amount', t.amount, 'method', p.method, 'order_number', o.order_number,
      'reference', p.reference, 'at', t.created_at, 'by', coalesce(t.gateway_payload->>'by', t.gateway_payload->>'verified_by')) x
    from payment_transactions t join payments p on p.id = t.payment_id join orders o on o.id = p.order_id
    order by t.created_at desc, t.id desc limit 30) s;

  select coalesce(jsonb_agg(x order by (x->>'incurred_on') desc, (x->>'description')), '[]') into v_exp from (
    select jsonb_build_object('id', e.id, 'description', e.description, 'category', e.category, 'amount', e.amount,
      'incurred_on', e.incurred_on, 'approved', e.approved_by is not null, 'recorded_by', r.full_name) x
    from expenses e join employees r on r.id = e.recorded_by order by e.incurred_on desc, e.id limit 20) s;

  return jsonb_build_object('awaiting', v_awaiting, 'due', v_due, 'refund_due', v_refund, 'recent', v_recent,
                            'expenses', v_exp, 'upcoming_count', v_upcoming);
end $$;

-- 7. Sales summary. "Sales" means money confirmed in the period (verified payments), so unpaid orders never count. ---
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
    where p.status = 'verified' and p.verified_at >= v_from and p.verified_at < v_to;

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
    'sales_today', (select coalesce(sum(amount),0) from payments where status = 'verified' and verified_at >= v_day),
    'sales_week',  (select coalesce(sum(amount),0) from payments where status = 'verified' and verified_at >= v_week),
    'sales_month', (select coalesce(sum(amount),0) from payments where status = 'verified' and verified_at >= v_month),
    'collected', v_collected, 'payments', v_orders, 'by_method', v_methods, 'by_type', v_types, 'by_category', v_cats,
    'delivery_charges', v_fees, 'discounts', v_disc, 'refunds', v_refunds,
    'pending_amount', v_pending, 'pending_count', v_pending_n,
    'expenses', v_exp, 'expenses_unapproved', v_exp_unapproved,
    'item_sales', v_item_rev, 'costed_item_sales', v_costed_rev, 'item_cost', v_cost,
    'gross_profit', v_costed_rev - v_cost,
    'net_after_expenses', v_collected - v_refunds - v_exp);
end $$;

revoke execute on function confirm_payment(uuid, payment_method, text, text), reject_payment(uuid, text), refund_payment(uuid, text),
  record_expense(text, text, numeric, date), approve_expense(uuid), finance_board(), finance_summary(text) from public, anon;
grant execute on function confirm_payment(uuid, payment_method, text, text), reject_payment(uuid, text), refund_payment(uuid, text),
  record_expense(text, text, numeric, date), approve_expense(uuid), finance_board(), finance_summary(text) to authenticated, service_role;
