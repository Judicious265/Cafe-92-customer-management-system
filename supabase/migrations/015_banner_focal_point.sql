-- Migration 015: a focal point for each homepage banner.
-- The hero crops a photo to fit phones, tablets and wide screens. The focal point (percent from the left
-- and from the top, 0-100) says which part of the picture must stay in view, e.g. the Cafe 92 sign.
-- NULL means "automatic" (the site uses a sensible default). Staff set it in Administration > Homepage banners.
-- Table-level grants from migration 014 already cover new columns; no policy changes are needed.

alter table public.promotional_banners
  add column if not exists focal_x smallint,
  add column if not exists focal_y smallint;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'promotional_banners_focal_x_range') then
    alter table public.promotional_banners
      add constraint promotional_banners_focal_x_range check (focal_x is null or focal_x between 0 and 100);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'promotional_banners_focal_y_range') then
    alter table public.promotional_banners
      add constraint promotional_banners_focal_y_range check (focal_y is null or focal_y between 0 and 100);
  end if;
end $$;
