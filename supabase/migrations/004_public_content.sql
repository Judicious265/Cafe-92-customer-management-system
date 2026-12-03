-- 004: Public-facing content access (Phase 4).

-- 1. Stop exposing cost_price (and internal prep notes) to anonymous visitors.
--    The base table becomes staff-only; the public site reads a view with safe columns.
drop policy if exists menu_public_read on menu_items;
create policy menu_staff_read on menu_items for select
  using (has_permission('menu.manage') or has_permission('orders.read'));

create or replace view menu_items_public as
  select id, category_id, name, description, price, image_url, is_available, is_special, created_at
  from menu_items;
grant select on menu_items_public to anon, authenticated;

-- 2. Testimonials: admin-curated feedback only, exposed through a view without customer identifiers.
alter table customer_feedback
  add column if not exists is_featured boolean not null default false,
  add column if not exists testimonial_name text;

create or replace view public_testimonials as
  select id, rating, comment, testimonial_name, created_at
  from customer_feedback
  where is_featured and comment is not null and testimonial_name is not null;
grant select on public_testimonials to anon, authenticated;

-- 3. More settings keys the public site may read (social links, contact details, location).
drop policy if exists settings_public_read on restaurant_settings;
create policy settings_public_read on restaurant_settings for select
  using (key in ('alcohol_notice','theme','restaurant_info','operating_hours',
                 'dine_in_payment_timing','social_links','contact_info'));

-- 4. Public media bucket for menu photos, banners and restaurant pictures.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('public-media', 'public-media', true, 5242880, array['image/jpeg','image/png','image/webp'])
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

create policy media_staff_insert on storage.objects for insert
  with check (bucket_id = 'public-media' and (has_permission('menu.manage') or has_permission('banners.manage')));
create policy media_staff_update on storage.objects for update
  using (bucket_id = 'public-media' and (has_permission('menu.manage') or has_permission('banners.manage')));
create policy media_staff_delete on storage.objects for delete
  using (bucket_id = 'public-media' and (has_permission('menu.manage') or has_permission('banners.manage')));

-- Default settings placeholders (empty; the admin fills these in)
insert into restaurant_settings (key, value) values
  ('social_links', '{}'),
  ('contact_info', '{}')
on conflict (key) do nothing;
