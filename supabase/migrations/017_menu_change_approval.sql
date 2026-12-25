-- Migration 017: menu management for more roles, with approval where it is needed.
--
--  * supervisor gets menu.manage: may edit categories and menu items directly (like the administrator).
--  * kitchen and bartender get a NEW permission, menu.propose. They never write to the menu themselves.
--    They send a change request for their own station (kitchen: food, bartender: drinks); a manager, supervisor
--    or administrator approves or rejects it, and only on approval is the change saved.
--    (They are deliberately not given menu.manage: that permission lets the signed-in API write straight to the
--    menu tables, which would bypass the approval step.)
--  * manager approves or rejects requests but does not edit the menu directly.
-- Cost prices are never shown to kitchen or bartender.

alter type notification_kind add value if not exists 'menu_change_pending';
alter type notification_kind add value if not exists 'menu_change_decided';

insert into permissions (code, description) values ('menu.propose', 'Suggest menu changes for their own station (needs approval)')
on conflict (code) do nothing;
insert into role_permissions (role_id, permission_id)
select r.id, p.id from roles r join permissions p on (r.code, p.code) in (('supervisor','menu.manage'), ('kitchen','menu.propose'), ('bartender','menu.propose'))
on conflict do nothing;

create table if not exists menu_change_requests (
  id uuid primary key default gen_random_uuid(),
  requested_by uuid not null references employees(id),
  station item_station not null,
  kind text not null check (kind in ('item','category')),
  target_id uuid,                                   -- null = a new item or category
  payload jsonb not null,
  status text not null default 'pending' check (status in ('pending','approved','rejected','withdrawn')),
  decided_by uuid references employees(id),
  decided_at timestamptz,
  decision_note text,
  created_at timestamptz not null default now()
);
alter table menu_change_requests enable row level security;        -- no policies, no grants: only the functions below
create index if not exists menu_change_pending_idx on menu_change_requests (created_at) where status = 'pending';
create index if not exists menu_change_requester_idx on menu_change_requests (requested_by, created_at desc);

create or replace function _menu_picture_ok(p text) returns boolean language sql immutable as
$$ select p is null or (length(p) <= 500 and p ~ '^https://') $$;

-- Check and tidy one proposed change. Returns the clean payload (only known fields).
create or replace function _menu_clean(p_kind text, p_station item_station, p_target uuid, p jsonb, p_may_alcohol boolean) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_name text := btrim(coalesce(p->>'name', '')); v_price numeric; v_cat menu_categories%rowtype; v_sort int;
begin
  if p_kind = 'category' then
    if length(v_name) < 2 or length(v_name) > 60 then raise exception 'C92: Enter a category name (2 to 60 characters).'; end if;
    begin v_sort := coalesce(nullif(p->>'sort_order', '')::int, 0); exception when others then raise exception 'C92: Sort order must be a whole number.'; end;
    if v_sort < -1000 or v_sort > 1000 then raise exception 'C92: Sort order must be a whole number.'; end if;
    if p_target is not null and not exists (select 1 from menu_categories where id = p_target and station = p_station) then
      raise exception 'C92: You can only change categories of your own station.'; end if;
    return jsonb_build_object('name', v_name, 'sort_order', v_sort, 'is_active', coalesce((p->>'is_active')::boolean, true),
                              'is_alcoholic', p_may_alcohol and coalesce((p->>'is_alcoholic')::boolean, false));
  end if;

  select * into v_cat from menu_categories where id = nullif(p->>'category_id', '')::uuid;
  if not found or v_cat.station <> p_station then raise exception 'C92: Choose one of your own station''s categories.'; end if;
  if length(v_name) < 2 or length(v_name) > 100 then raise exception 'C92: Enter the item name (2 to 100 characters).'; end if;
  begin v_price := (p->>'price')::numeric; exception when others then raise exception 'C92: Enter a valid price in MWK.'; end;
  if v_price is null or v_price < 0 or v_price > 10000000 then raise exception 'C92: Enter a valid price in MWK.'; end if;
  if length(coalesce(p->>'description', '')) > 500 or length(coalesce(p->>'prep_notes', '')) > 300 then
    raise exception 'C92: The description or preparation note is too long.'; end if;
  if not _menu_picture_ok(nullif(p->>'image_url', '')) then raise exception 'C92: Choose a photo, or use a link that starts with https://.'; end if;
  if p_target is not null and not exists (select 1 from menu_items i join menu_categories c on c.id = i.category_id where i.id = p_target and c.station = p_station) then
    raise exception 'C92: You can only change items of your own station.'; end if;
  return jsonb_build_object('category_id', v_cat.id, 'name', v_name, 'price', v_price,
    'description', nullif(btrim(coalesce(p->>'description', '')), ''), 'image_url', nullif(p->>'image_url', ''),
    'prep_notes', nullif(btrim(coalesce(p->>'prep_notes', '')), ''),
    'is_available', coalesce((p->>'is_available')::boolean, true), 'is_special', coalesce((p->>'is_special')::boolean, false));
end $$;
revoke execute on function _menu_picture_ok(text), _menu_clean(text, item_station, uuid, jsonb, boolean) from public, anon, authenticated;

-- Kitchen / bartender: send a change for approval --------------------------------------------------------------
create or replace function propose_menu_change(p_kind text, p_target uuid, p_payload jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare v_role text := current_role_code(); v_station item_station; v_clean jsonb; v_id uuid; v_title text; v_me text; r uuid;
begin
  if v_role not in ('kitchen','bartender') or not has_permission('menu.propose') then raise exception 'C92: Your role cannot suggest menu changes.'; end if;
  if p_kind not in ('item','category') then raise exception 'C92: Invalid request.'; end if;
  v_station := case v_role when 'kitchen' then 'kitchen' else 'bar' end;
  if (select count(*) from menu_change_requests where requested_by = auth.uid() and status = 'pending') >= 25 then
    raise exception 'C92: You already have many changes waiting. Please wait for them to be approved.'; end if;
  v_clean := _menu_clean(p_kind, v_station, p_target, coalesce(p_payload, '{}'::jsonb), v_role = 'bartender');

  -- a newer suggestion for the same thing replaces the older one that is still waiting
  if p_target is not null then
    update menu_change_requests set status = 'withdrawn', decided_at = now(), decision_note = 'Replaced by a newer suggestion'
     where requested_by = auth.uid() and status = 'pending' and kind = p_kind and target_id = p_target;
  end if;
  insert into menu_change_requests (requested_by, station, kind, target_id, payload)
  values (auth.uid(), v_station, p_kind, p_target, v_clean) returning id into v_id;

  select full_name into v_me from employees where id = auth.uid();
  v_title := (case when p_target is null then 'New ' else 'Change to ' end) || p_kind || ': ' || (v_clean->>'name');
  for r in select id from roles where code in ('manager','supervisor','admin') loop
    insert into notifications (kind, target_role_id, payload, dedupe_key)
    values ('menu_change_pending', r, jsonb_build_object('title', v_title, 'by', v_me, 'station', v_station, 'request_id', v_id), 'mcp:' || v_id || ':' || r)
    on conflict (dedupe_key) where dedupe_key is not null do nothing;
  end loop;
  return v_id;
end $$;

-- Manager / supervisor / admin: approve (the change is saved now) or reject ------------------------------------
create or replace function decide_menu_change(p_id uuid, p_approve boolean, p_note text default null) returns text
language plpgsql security definer set search_path = public as $$
declare v_role text := current_role_code(); q menu_change_requests%rowtype; v_note text := nullif(btrim(coalesce(p_note, '')), ''); v_new text;
begin
  if v_role not in ('manager','supervisor','admin') then raise exception 'C92: Only a manager, supervisor or administrator can decide this.'; end if;
  select * into q from menu_change_requests where id = p_id for update;           -- two approvers at once: one wins
  if not found then raise exception 'C92: Request not found.'; end if;
  v_new := case when p_approve then 'approved' else 'rejected' end;
  if q.status = v_new then return q.status; end if;                                  -- repeat of the same decision: nothing to do
  if q.status <> 'pending' then raise exception 'C92: This request was already %.', q.status; end if;
  if not p_approve and (v_note is null or length(v_note) < 3) then raise exception 'C92: Please give a short reason for rejecting.'; end if;
  if length(coalesce(v_note, '')) > 300 then raise exception 'C92: The note is too long.'; end if;

  if p_approve then
    if q.kind = 'category' then
      if q.target_id is null then
        insert into menu_categories (name, station, is_alcoholic, sort_order, is_active)
        values (q.payload->>'name', q.station, (q.payload->>'is_alcoholic')::boolean, (q.payload->>'sort_order')::int, (q.payload->>'is_active')::boolean);
      else
        update menu_categories set name = q.payload->>'name', is_alcoholic = (q.payload->>'is_alcoholic')::boolean,
               sort_order = (q.payload->>'sort_order')::int, is_active = (q.payload->>'is_active')::boolean
         where id = q.target_id and station = q.station;
        if not found then raise exception 'C92: That category no longer exists.'; end if;
      end if;
    else
      if not exists (select 1 from menu_categories where id = (q.payload->>'category_id')::uuid and station = q.station) then
        raise exception 'C92: The category for this item no longer exists.'; end if;
      if q.target_id is null then
        insert into menu_items (category_id, name, description, price, image_url, prep_notes, is_available, is_special)
        values ((q.payload->>'category_id')::uuid, q.payload->>'name', q.payload->>'description', (q.payload->>'price')::numeric,
                q.payload->>'image_url', q.payload->>'prep_notes', (q.payload->>'is_available')::boolean, (q.payload->>'is_special')::boolean);
      else
        update menu_items set category_id = (q.payload->>'category_id')::uuid, name = q.payload->>'name', description = q.payload->>'description',
               price = (q.payload->>'price')::numeric, image_url = q.payload->>'image_url', prep_notes = q.payload->>'prep_notes',
               is_available = (q.payload->>'is_available')::boolean, is_special = (q.payload->>'is_special')::boolean
         where id = q.target_id;
        if not found then raise exception 'C92: That item no longer exists.'; end if;
      end if;
    end if;
  end if;

  update menu_change_requests set status = v_new, decided_by = auth.uid(), decided_at = now(), decision_note = v_note where id = p_id;
  insert into notifications (kind, target_employee_id, payload, dedupe_key)
  values ('menu_change_decided', q.requested_by,
          jsonb_build_object('title', (case when q.target_id is null then 'New ' else 'Change to ' end) || q.kind || ': ' || (q.payload->>'name'),
                             'approved', p_approve, 'note', v_note, 'by', (select full_name from employees where id = auth.uid())),
          'mcd:' || p_id)
  on conflict (dedupe_key) where dedupe_key is not null do nothing;
  return v_new;
end $$;

-- Requester: take back a suggestion that is still waiting ---------------------------------------------------------
create or replace function withdraw_menu_change(p_id uuid) returns text
language plpgsql security definer set search_path = public as $$
declare q menu_change_requests%rowtype;
begin
  select * into q from menu_change_requests where id = p_id and requested_by = auth.uid() for update;
  if not found then raise exception 'C92: Request not found.'; end if;
  if q.status = 'withdrawn' then return q.status; end if;
  if q.status <> 'pending' then raise exception 'C92: This request was already %.', q.status; end if;
  update menu_change_requests set status = 'withdrawn', decided_at = now() where id = p_id;
  return 'withdrawn';
end $$;

-- The list: approvers see everyone's, kitchen and bartender see their own ------------------------------------------------
create or replace function list_menu_changes() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_role text := current_role_code(); v_all boolean := v_role in ('manager','supervisor','admin'); v jsonb;
begin
  if v_role is null or not (v_all or v_role in ('kitchen','bartender')) then raise exception 'C92: You cannot open this page.'; end if;
  select coalesce(jsonb_agg(x order by (x->>'status' = 'pending') desc, x->>'created_at' desc), '[]'::jsonb) into v from (
    select jsonb_build_object('id', q.id, 'kind', q.kind, 'target_id', q.target_id, 'station', q.station, 'status', q.status, 'payload', q.payload,
             'current', case when q.target_id is null then null when q.kind = 'item'
                          then (select jsonb_build_object('category_id', i.category_id, 'name', i.name, 'price', i.price, 'description', i.description, 'image_url', i.image_url,
                                  'prep_notes', i.prep_notes, 'is_available', i.is_available, 'is_special', i.is_special) from menu_items i where i.id = q.target_id)
                          else (select jsonb_build_object('name', c.name, 'sort_order', c.sort_order, 'is_active', c.is_active, 'is_alcoholic', c.is_alcoholic) from menu_categories c where c.id = q.target_id) end,
             'requested_by', q.requested_by, 'requester', e.full_name, 'created_at', q.created_at,
             'decided_at', q.decided_at, 'decider', d.full_name, 'decision_note', q.decision_note) as x
      from menu_change_requests q join employees e on e.id = q.requested_by left join employees d on d.id = q.decided_by
     where (v_all or q.requested_by = auth.uid()) and (q.status = 'pending' or q.created_at > now() - interval '30 days')
     order by (q.status = 'pending') desc, q.created_at desc limit 100) s;
  return v;
end $$;

-- What kitchen / bartender may see and edit: their own station, never the cost price ------------------------------------
create or replace function menu_editor_data() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_role text := current_role_code(); v_station item_station;
begin
  if v_role not in ('kitchen','bartender') or not has_permission('menu.propose') then raise exception 'C92: You cannot open this page.'; end if;
  v_station := case v_role when 'kitchen' then 'kitchen' else 'bar' end;
  return jsonb_build_object(
    'categories', (select coalesce(jsonb_agg(to_jsonb(c) order by c.sort_order, c.name), '[]'::jsonb) from
                    (select id, name, station, is_alcoholic, sort_order, is_active from menu_categories where station = v_station) c),
    'items', (select coalesce(jsonb_agg(to_jsonb(i) order by i.name), '[]'::jsonb) from
                    (select i.id, i.category_id, i.name, i.description, i.price, i.image_url, i.prep_notes, i.is_available, i.is_special
                       from menu_items i join menu_categories c on c.id = i.category_id where c.station = v_station) i));
end $$;

do $$ declare f text; begin
  foreach f in array array['propose_menu_change(text,uuid,jsonb)', 'decide_menu_change(uuid,boolean,text)', 'withdraw_menu_change(uuid)', 'list_menu_changes()', 'menu_editor_data()'] loop
    execute format('revoke execute on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;
