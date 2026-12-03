-- 003: Roles, permissions and their mapping. Idempotent.

insert into roles (code, name) values
  ('waiter','Waiter'),
  ('kitchen','Kitchen staff'),
  ('bartender','Bartender'),
  ('delivery','Delivery personnel'),
  ('finance','Finance officer'),
  ('supervisor','Supervisor'),
  ('manager','Manager'),
  ('admin','System administrator')
on conflict (code) do nothing;

insert into permissions (code, description) values
  ('orders.read','View orders'),
  ('orders.update_status','Advance order status'),
  ('orders.assign','Reassign orders between staff'),
  ('orders.approve_cancel','Approve refunds and cancellations'),
  ('kitchen.update','Update food preparation'),
  ('bar.update','Update drink preparation'),
  ('delivery.assign','Assign delivery personnel'),
  ('delivery.update','Update own delivery assignments'),
  ('delivery.configure','Manage delivery zones and fees'),
  ('finance.manage','Verify payments, record expenses'),
  ('reports.view','View analytics and financial reports'),
  ('feedback.handle','Handle customer feedback and complaints'),
  ('menu.manage','Manage categories and menu items'),
  ('tables.manage','Manage restaurant tables'),
  ('banners.manage','Manage banners and promotions'),
  ('settings.manage','Manage restaurant settings'),
  ('admin.users','Manage employee and customer accounts'),
  ('admin.roles','Manage roles and permissions'),
  ('admin.audit','View audit logs')
on conflict (code) do nothing;

-- role -> permission mapping
with m(role, perm) as (values
  ('waiter','orders.read'), ('waiter','orders.update_status'),
  ('kitchen','orders.read'), ('kitchen','kitchen.update'), ('kitchen','orders.update_status'),
  ('bartender','orders.read'), ('bartender','bar.update'), ('bartender','orders.update_status'),
  ('delivery','delivery.update'), ('delivery','orders.read'), ('delivery','orders.update_status'),
  ('finance','orders.read'), ('finance','finance.manage'), ('finance','reports.view'),
  ('supervisor','orders.read'), ('supervisor','orders.update_status'), ('supervisor','orders.assign'),
  ('supervisor','delivery.assign'), ('supervisor','feedback.handle'), ('supervisor','reports.view'),
  ('manager','orders.read'), ('manager','orders.update_status'), ('manager','orders.assign'),
  ('manager','orders.approve_cancel'), ('manager','delivery.assign'), ('manager','feedback.handle'),
  ('manager','reports.view'), ('manager','finance.manage'),
  ('admin','orders.read'), ('admin','menu.manage'), ('admin','tables.manage'),
  ('admin','banners.manage'), ('admin','settings.manage'), ('admin','delivery.configure'),
  ('admin','admin.users'), ('admin','admin.roles'), ('admin','admin.audit'), ('admin','reports.view')
)
insert into role_permissions (role_id, permission_id)
select r.id, p.id from m join roles r on r.code = m.role join permissions p on p.code = m.perm
on conflict do nothing;

-- Default settings (admin-editable)
insert into restaurant_settings (key, value) values
  ('dine_in_payment_timing', '"after_meal"'),
  ('restaurant_info', '{"name":"Cafe 92","city":"Lilongwe","country":"Malawi"}'),
  ('operating_hours', '{}')
on conflict (key) do nothing;
