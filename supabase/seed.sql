-- Cafe 92 SAMPLE data, so the site and ordering flow can be tried straight away.
-- Run AFTER the migrations. Safe to run more than once (it skips anything that already exists).
--
-- !! Names and prices below are PLACEHOLDERS. Edit them in the Supabase Table Editor
-- !! (menu_items.price, delivery_fees.fee, ...) to match the real Cafe 92 menu before launch.
-- Prices are in Malawi Kwacha (MWK).

do $seed$
declare
  c_break uuid; c_main uuid; c_snack uuid; c_drink uuid; c_beer uuid;
  i uuid; z uuid;

begin
  -- categories ----------------------------------------------------------------------------
  insert into menu_categories (name, station, is_alcoholic, sort_order)
  select v.name, v.station::item_station, v.alc, v.ord
  from (values
    ('Breakfast',        'kitchen', false, 1),
    ('Main Meals',       'kitchen', false, 2),
    ('Snacks and Sides', 'kitchen', false, 3),
    ('Drinks',           'bar',     false, 4),
    ('Beers and Spirits','bar',     true,  5)
  ) as v(name, station, alc, ord)
  where not exists (select 1 from menu_categories m where m.name = v.name);

  select id into c_break from menu_categories where name = 'Breakfast';
  select id into c_main  from menu_categories where name = 'Main Meals';
  select id into c_snack from menu_categories where name = 'Snacks and Sides';
  select id into c_drink from menu_categories where name = 'Drinks';
  select id into c_beer  from menu_categories where name = 'Beers and Spirits';

  -- items (category, name, description, price, special) -------------------------------------
  insert into menu_items (category_id, name, description, price, is_special)
  select v.cat, v.name, v.descr, v.price, v.special
  from (values
    (c_break, 'Full English Breakfast',  'Eggs, sausage, bacon, tomato, beans and toast.',        9500,  false),
    (c_break, 'Egg and Toast',           'Two eggs your way with buttered toast.',                 4500,  false),
    (c_main,  'Chicken and Chips',       'Grilled chicken quarter with golden chips.',             9000,  true),
    (c_main,  'Chambo and Nsima',        'Lake Malawi chambo with nsima and relish.',             12000,  true),
    (c_main,  'Beef Stew and Rice',      'Slow-cooked beef stew over steamed rice.',               8500,  false),
    (c_main,  'Burger and Chips',        'Beef burger with cheese, salad and chips.',              8000,  false),
    (c_snack, 'Plain Chips',             'Freshly fried chips.',                                   3000,  false),
    (c_snack, 'Samosas (4)',             'Crispy samosas with chilli sauce.',                      3500,  false),
    (c_drink, 'Coffee',                  'Freshly brewed coffee.',                                 2500,  false),
    (c_drink, 'Soft Drink 300ml',        'Coke, Fanta or Sprite.',                                 1500,  false),
    (c_drink, 'Fresh Juice',             'Seasonal fruit juice.',                                  3000,  false),
    (c_beer,  'Carlsberg Green',         'Cold Carlsberg lager, 375ml.',                           2500,  false),
    (c_beer,  'Castle Lager',            'Cold Castle lager, 375ml.',                              2500,  false)
  ) as v(cat, name, descr, price, special)
  where not exists (select 1 from menu_items m where m.name = v.name);

  -- options: "Size" is pick-one; "Extras" is pick-any (allow_multiple) ------------------------
  select id into i from menu_items where name = 'Chicken and Chips';
  insert into menu_item_customisations (menu_item_id, group_name, option_name, price_delta, allow_multiple)
  select i, v.g, v.o, v.d, v.m from (values
    ('Size',   'Regular',      0,    false),
    ('Size',   'Large',        2000, false),
    ('Extras', 'Extra chilli', 0,    true),
    ('Extras', 'Coleslaw',     1000, true)
  ) as v(g, o, d, m)
  where i is not null and not exists (select 1 from menu_item_customisations c where c.menu_item_id = i and c.option_name = v.o);

  select id into i from menu_items where name = 'Coffee';
  insert into menu_item_customisations (menu_item_id, group_name, option_name, price_delta, allow_multiple)
  select i, v.g, v.o, v.d, v.m from (values
    ('Milk',  'With milk',   0,   false),
    ('Milk',  'Black',       0,   false),
    ('Extras','Extra shot',  1000,true)
  ) as v(g, o, d, m)
  where i is not null and not exists (select 1 from menu_item_customisations c where c.menu_item_id = i and c.option_name = v.o);

  -- delivery areas in Lilongwe with their current fee ------------------------------------------
  insert into delivery_zones (name)
  select v.name from (values ('Area 3'), ('Area 10'), ('Area 18'), ('Area 47'), ('Kawale'), ('Falls Estate')) as v(name)
  where not exists (select 1 from delivery_zones d where d.name = v.name);

  for z in select id from delivery_zones d
           where not exists (select 1 from delivery_fees f where f.zone_id = d.id) loop
    insert into delivery_fees (zone_id, fee) values (z, 2500);
  end loop;

  -- dine-in tables (each gets its own random QR token) -----------------------------------------
  insert into tables (label, seats)
  select v.label, v.seats from (values ('T1',2),('T2',2),('T3',4),('T4',4),('T5',6),('T6',6)) as v(label, seats)
  where not exists (select 1 from tables t where t.label = v.label);

  -- restaurant name ------------------------------------------------------------------------------
  insert into restaurant_settings (key, value)
  values ('restaurant_info', '{"name":"Cafe 92","tagline":"Good food, good company, Lilongwe"}'::jsonb)
  on conflict (key) do nothing;
end
$seed$;

-- Handy: see each table's QR link token (use as /checkout?table=<qr_token> until Phase 7 adds QR pages)
-- select label, qr_token from tables order by label;
