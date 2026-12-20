-- Give an existing Supabase Auth user a staff role. Staff are created in two steps:
--
--   1. Supabase dashboard > Authentication > Users > "Add user" > "Create new user":
--      enter their email and a strong password, and tick "Auto Confirm User".
--      Staff sign in at  <your site>/staff/login
--   2. Edit the three values below and run this script in the SQL editor.
--
-- Roles: waiter, kitchen, bartender, delivery, finance, supervisor, manager, admin
-- Every role has its screens now. After the first admin exists, create other staff in the app under Administration > Staff accounts instead of using this script.
-- Run it again with a different role to change someone's role. To remove access, set is_active = false.

insert into employees (id, full_name, role_id)
select u.id, 'Full Name Here', r.id
from auth.users u, roles r
where u.email = 'staff.email@example.com' and r.code = 'waiter'
on conflict (id) do update set full_name = excluded.full_name, role_id = excluded.role_id, is_active = true;

-- Optional: make a waiter responsible for a table, so its orders go to them first
-- update tables set assigned_waiter_id = (select id from auth.users where email = 'staff.email@example.com') where label = 'T1';
