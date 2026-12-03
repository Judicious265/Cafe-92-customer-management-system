-- Phase 6: order placement.
-- One transactional function creates an order, its items, its payment record and its first
-- status-history row. Prices are NEVER taken from the client: every price, option charge,
-- availability flag and delivery fee is read from the database inside the transaction and
-- snapshotted onto the order, so later menu edits cannot change a placed order.

-- Customisation groups are single-choice unless the admin marks them "allow multiple"
-- (e.g. "Size" = pick one, "Extras" = pick several).
alter table menu_item_customisations add column if not exists allow_multiple boolean not null default false;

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

-- Only the server (service role) may place orders; never callable straight from the browser.
revoke execute on function place_order(jsonb) from public, anon, authenticated;
grant execute on function place_order(jsonb) to service_role;

-- Public read of the current delivery fee per active zone (used by the checkout form).
create or replace view delivery_zones_public with (security_invoker = false) as
  select z.id, z.name,
    (select f.fee from delivery_fees f where f.zone_id = z.id and f.effective_from <= now()
      order by f.effective_from desc limit 1) as fee
  from delivery_zones z where z.is_active;
grant select on delivery_zones_public to anon, authenticated, service_role;
