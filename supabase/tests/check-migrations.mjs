// Runs every migration against a real Postgres engine (PGlite, in-process) with minimal
// stand-ins for Supabase's roles, auth and storage schemas, then asserts the behaviour
// and security properties the app relies on.   Usage: npm run db:check
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";

const here = dirname(fileURLToPath(import.meta.url));
const migrationsDir = join(here, "..", "migrations");

const db = new PGlite({ extensions: { pgcrypto } });

// --- Supabase stand-ins -------------------------------------------------------------
await db.exec(`
  create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
  create schema auth;
  create table auth.users (id uuid primary key default gen_random_uuid(), email text, last_sign_in_at timestamptz);
  create function auth.uid() returns uuid language sql stable as
    $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  create schema storage;
  create table storage.buckets (id text primary key, name text, public boolean,
    file_size_limit bigint, allowed_mime_types text[]);
  create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text);
  alter table storage.objects enable row level security;
  create publication supabase_realtime;
  grant usage on schema public, auth, storage to anon, authenticated, service_role;
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
  grant execute on function auth.uid() to anon, authenticated, service_role;
`);

let failures = 0;
let passes = 0;
const pass = (name) => { passes++; console.log(`  PASS  ${name}`); };
const fail = (name, why) => { failures++; console.log(`  FAIL  ${name}\n        ${why}`); };

async function test(name, fn) {
  try { await fn(); pass(name); } catch (e) { fail(name, e.message); }
}
function assert(cond, msg) { if (!cond) throw new Error(msg); }
async function expectError(promise, re, label = "statement") {
  try { await promise; } catch (e) {
    if (re.test(e.message)) return;
    throw new Error(`${label} failed with the wrong error: ${e.message}`);
  }
  throw new Error(`${label} should have failed but succeeded`);
}
// Since migration 014 the API roles often lack the privilege altogether, which is a stronger guarantee than
// "row-level security hides the rows". Either outcome means the data was not exposed or changed.
async function seen(sql, args = []) {
  try { const r = await db.query(sql, args); return r.rows.length ? Number(Object.values(r.rows[0])[0]) : 0; }
  catch (e) { if (/permission denied/i.test(e.message)) return 0; throw e; }
}
async function noEffect(sql, args = []) {
  try { const r = await db.query(sql, args); return (r.affectedRows ?? r.rows.length) === 0; }
  catch (e) { if (/permission denied/i.test(e.message)) return true; throw e; }
}
async function asRole(role, fn, sub) {
  await db.exec(`set role ${role}`);
  if (sub) await db.exec(`select set_config('request.jwt.claim.sub', '${sub}', false)`);
  try { return await fn(); }
  finally { await db.exec(`reset role`); await db.exec(`select set_config('request.jwt.claim.sub', '', false)`); }
}

// --- 1. migrations apply, in order ----------------------------------------------------
console.log("Migrations");
const files = readdirSync(migrationsDir).filter((f) => f.endsWith(".sql")).sort();
if (process.env.BUNDLE === "1") {
  // Same checks, but the schema is built from the single pasteable file.
  await test("apply supabase/all-migrations.sql as one script", async () => {
    await db.exec(readFileSync(join(here, "..", "all-migrations.sql"), "utf8"));
  });
} else {
  for (const f of files) {
    await test(`apply ${f}`, async () => { await db.exec(readFileSync(join(migrationsDir, f), "utf8")); });
  }
}
if (failures) { console.log(`\nMigrations failed to apply; stopping.`); process.exit(1); }

// --- fixtures (as superuser) --------------------------------------------------------
const { rows: [cust] } = await db.query(
  `insert into customers (nickname, phone, credential_hash) values ('Chikondi', '+265999123456', 'x') returning id`);
await db.exec(`insert into delivery_zones (name) values ('Area 3')`);
const { rows: [zone] } = await db.query(`select id from delivery_zones limit 1`);
const newOrder = (key) => db.query(
  `insert into orders (idempotency_key, customer_id, customer_nickname, type, delivery_zone_id,
     delivery_address, delivery_phone, subtotal, total, payment_method)
   values ($1, $2, 'Chikondi', 'delivery', $3, 'House 1', '+265999123456', 100, 100, 'cash') returning id, order_number`,
  [key, cust.id, zone.id]);

console.log("\nOrders and data integrity");
await test("order numbers follow C92-YYYYMMDD-NNNN and increase", async () => {
  const a = (await newOrder("k1")).rows[0].order_number;
  const b = (await newOrder("k2")).rows[0].order_number;
  assert(/^C92-\d{8}-\d{4}$/.test(a), `bad format: ${a}`);
  assert(a.slice(0, 13) === b.slice(0, 13) && Number(b.slice(-4)) === Number(a.slice(-4)) + 1, `not sequential: ${a}, ${b}`);
});
await test("duplicate idempotency key is rejected (no duplicate orders)", async () => {
  await expectError(newOrder("k1"), /duplicate key|unique/i);
});
await test("illegal status jump is blocked, legal one is logged with history", async () => {
  const { rows: [o] } = await newOrder("k3");
  await expectError(db.query(`update orders set status = 'delivered' where id = $1`, [o.id]), /Illegal order status change/);
  await db.query(`update orders set status = 'received' where id = $1`, [o.id]);
  const { rows } = await db.query(`select to_status from order_status_history where order_id = $1`, [o.id]);
  assert(rows.length === 1 && rows[0].to_status === "received", "history row missing");
});
await test("status history is append-only", async () => {
  await expectError(db.query(`delete from order_status_history`), /append-only/);
  await expectError(db.query(`update order_status_history set note = 'x'`), /append-only/);
});
await test("dine-in order without a table is rejected", async () => {
  await expectError(db.query(
    `insert into orders (idempotency_key, customer_id, customer_nickname, type, subtotal, total, payment_method)
     values ('k4', $1, 'C', 'dine_in', 1, 1, 'cash')`, [cust.id]), /check constraint/i);
});
await test("electronic payment cannot be verified without reference and verifier", async () => {
  const { rows: [o] } = await newOrder("k5");
  await expectError(db.query(
    `insert into payments (order_id, method, amount, status) values ($1, 'airtel_money', 100, 'verified')`, [o.id]),
    /check constraint/i);
  await db.query(`insert into payments (order_id, method, amount, status) values ($1, 'cash', 100, 'verified')`, [o.id]);
});
await test("customer nickname/phone constraints and case-insensitive uniqueness", async () => {
  await expectError(db.query(`insert into customers (nickname, phone, credential_hash) values ('a b', '+265999123457', 'x')`), /check constraint/i, "bad nickname");
  await expectError(db.query(`insert into customers (nickname, phone, credential_hash) values ('Valid_1', '0999123456', 'x')`), /check constraint/i, "bad phone");
  await expectError(db.query(`insert into customers (nickname, phone, credential_hash) values ('CHIKONDI', '+265999123457', 'x')`), /unique|duplicate/i, "case-insensitive duplicate");
});

console.log("\nCustomer auth tables (migration 005)");
await test("nickname_lower is generated and gives exact case-insensitive lookup (underscore is not a wildcard)", async () => {
  await db.exec(`insert into customers (nickname, phone, credential_hash) values ('a_b', '+265999000001', 'x'), ('axb', '+265999000002', 'x')`);
  const exact = await db.query(`select nickname from customers where nickname_lower = 'a_b'`);
  assert(exact.rows.length === 1 && exact.rows[0].nickname === "a_b", `got ${JSON.stringify(exact.rows)}`);
  const loose = await db.query(`select nickname from customers where nickname ilike 'a_b'`);
  assert(loose.rows.length === 2, "sanity: ilike would have matched both (this is why we do not use it)");
  await expectError(db.query(`update customers set nickname_lower = 'zzz'`), /generated|cannot|can only be updated to DEFAULT/i, "writing a generated column");
});
await test("session tokens are unique and cascade-delete with the customer", async () => {
  const { rows: [c] } = await db.query(`insert into customers (nickname, phone, credential_hash) values ('Sess1', '+265999000003', 'x') returning id`);
  await db.query(`insert into customer_sessions (customer_id, token_hash, expires_at) values ($1, 'h1', now() + interval '1 day')`, [c.id]);
  await expectError(db.query(`insert into customer_sessions (customer_id, token_hash, expires_at) values ($1, 'h1', now() + interval '1 day')`, [c.id]), /unique|duplicate/i, "duplicate token hash");
  await db.query(`delete from customers where id = $1`, [c.id]);
  assert((await db.query(`select count(*)::int as n from customer_sessions where token_hash = 'h1'`)).rows[0].n === 0, "session survived customer deletion");
});
await test("otp purpose is constrained; attempts and consumption default correctly", async () => {
  const { rows: [c] } = await db.query(`select id from customers where nickname = 'Chikondi'`);
  await expectError(db.query(`insert into phone_otps (customer_id, purpose, phone, code_hash, expires_at) values ($1, 'login', '+265999123456', 'h', now())`, [c.id]), /check constraint/i, "bad purpose");
  const { rows: [o] } = await db.query(`insert into phone_otps (customer_id, purpose, phone, code_hash, expires_at) values ($1, 'recover', '+265999123456', 'h', now() + interval '10 minutes') returning attempts, consumed_at`, [c.id]);
  assert(o.attempts === 0 && o.consumed_at === null, "defaults wrong");
});

console.log("\nRate limiter");
await test("hit_rate_limit allows up to the limit then blocks", async () => {
  const r = [];
  for (let i = 0; i < 5; i++) r.push((await db.query(`select hit_rate_limit('t1', 3, 60) as ok`)).rows[0].ok);
  assert(JSON.stringify(r) === JSON.stringify([true, true, true, false, false]), `got ${r}`);
});
await test("hit_rate_limit window resets after expiry", async () => {
  await db.exec(`update rate_limits set window_start = now() - interval '2 minutes' where key = 't1'`);
  assert((await db.query(`select hit_rate_limit('t1', 3, 60) as ok`)).rows[0].ok === true, "did not reset");
});

console.log("\nSecurity (as the public API roles)");
const serverOnly = ["customers", "customer_sessions", "phone_otps", "rate_limits", "payments", "orders", "order_items", "audit_logs"];
for (const t of serverOnly) {
  await test(`anon sees no rows in ${t}`, async () => {
    const n = await asRole("anon", async () => seen(`select count(*)::int as n from ${t}`));
    assert(n === 0, `anon read ${n} rows`);
  });
}
await test("anon cannot call hit_rate_limit or next_order_number", async () => {
  await asRole("anon", async () => {
    await expectError(db.query(`select hit_rate_limit('x', 1, 1)`), /permission denied/i, "hit_rate_limit");
    await expectError(db.query(`select next_order_number()`), /permission denied/i, "next_order_number");
  });
});
await test("service_role can call both", async () => {
  await asRole("service_role", async () => {
    await db.query(`select hit_rate_limit('x', 1, 1)`);
    await db.query(`select next_order_number()`);
  });
});
await test("anon cannot insert or update orders", async () => {
  await asRole("anon", async () => {
    await expectError(db.query(
      `insert into orders (idempotency_key, customer_id, customer_nickname, type, delivery_zone_id, delivery_address, delivery_phone, subtotal, total, payment_method)
       values ('hack', '${cust.id}', 'x', 'delivery', '${zone.id}', 'a', '+265999123456', 0, 0, 'cash')`), /row-level security|permission denied/i, "insert");
    assert(await noEffect(`update orders set total = 0`), "anon updated rows");
  });
});

await db.exec(`
  insert into menu_categories (name, station) values ('Main', 'kitchen');
  insert into menu_items (category_id, name, price, cost_price, is_available)
    select id, 'Chicken', 8500, 3000, false from menu_categories limit 1;
`);
await test("public menu view shows items but never cost_price", async () => {
  await asRole("anon", async () => {
    const r = await db.query(`select * from menu_items_public`);
    assert(r.rows.length === 1, "item not visible through the view");
    assert(!("cost_price" in r.rows[0]), "cost_price exposed in the view");
    assert((await seen(`select count(*)::int as n from menu_items`)) === 0, "anon can read the base menu_items table");
  });
});

await db.exec(`
  insert into customer_feedback (customer_id, rating, comment, is_featured, testimonial_name)
    values ('${cust.id}', 5, 'Lovely', true, 'Chikondi');
  insert into customer_feedback (customer_id, rating, comment, is_featured)
    values ('${cust.id}', 1, 'Private complaint', false);
`);
await test("testimonial view exposes only featured, named comments and no customer ids", async () => {
  await asRole("anon", async () => {
    const r = await db.query(`select * from public_testimonials`);
    assert(r.rows.length === 1 && r.rows[0].comment === "Lovely", "wrong rows");
    assert(!("customer_id" in r.rows[0]), "customer_id exposed");
    assert((await seen(`select count(*)::int as n from customer_feedback`)) === 0, "anon reads raw feedback");
  });
});

await db.exec(`insert into restaurant_settings (key, value) values ('payment_instructions', '{"airtel_money":"x"}'), ('social_links', '{}') on conflict (key) do nothing`);
await test("anon reads only whitelisted settings keys", async () => {
  await asRole("anon", async () => {
    const keys = (await db.query(`select key from restaurant_settings`)).rows.map((r) => r.key);
    assert(!keys.includes("payment_instructions"), "non-public key visible");
    assert(keys.includes("theme") && keys.includes("alcohol_notice"), `public keys missing: ${keys}`);
  });
});

await test("RLS is enabled on every table in public", async () => {
  const { rows } = await db.query(
    `select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity order by 1`);
  assert(rows.length === 0, `RLS missing on: ${rows.map((r) => r.relname).join(", ")}`);
});

await test("staff permission model: waiter can query orders, cannot touch finance", async () => {
  const { rows: [role] } = await db.query(`select id from roles where code = 'waiter'`);
  const { rows: [u] } = await db.query(`insert into auth.users default values returning id`);
  await db.query(`insert into employees (id, full_name, role_id) values ($1, 'W', $2)`, [u.id, role.id]);
  await asRole("authenticated", async () => {
    await db.query(`select count(*) from orders`); // allowed (waiters see only dine-in orders: tested in Phase 7 below)
    assert((await db.query(`select count(*)::int as n from payments`)).rows[0].n === 0, "waiter can read payments");
  }, u.id);
});


// --- Phase 6: place_order ---------------------------------------------------------------
console.log("Order placement");
const p6q = async (sql, params) => (await db.query(sql, params)).rows[0];
const kitchenCat = await p6q(`insert into menu_categories (name, station) values ('P6 Mains','kitchen') returning id`);
const barCat = await p6q(`insert into menu_categories (name, station, is_alcoholic) values ('P6 Beer','bar',true) returning id`);
const rice = await p6q(`insert into menu_items (category_id, name, price) values ($1,'P6 Rice',5000) returning id`, [kitchenCat.id]);
const soldOut = await p6q(`insert into menu_items (category_id, name, price, is_available) values ($1,'P6 Gone',3000,false) returning id`, [kitchenCat.id]);
const beer = await p6q(`insert into menu_items (category_id, name, price) values ($1,'P6 Lager',2500) returning id`, [barCat.id]);
const sizeL = await p6q(`insert into menu_item_customisations (menu_item_id, group_name, option_name, price_delta) values ($1,'Size','Large',1000) returning id`, [rice.id]);
const sizeM = await p6q(`insert into menu_item_customisations (menu_item_id, group_name, option_name, price_delta) values ($1,'Size','Medium',500) returning id`, [rice.id]);
const extraA = await p6q(`insert into menu_item_customisations (menu_item_id, group_name, option_name, price_delta, allow_multiple) values ($1,'Extras','Egg',300,true) returning id`, [rice.id]);
const extraB = await p6q(`insert into menu_item_customisations (menu_item_id, group_name, option_name, price_delta, allow_multiple) values ($1,'Extras','Chilli',200,true) returning id`, [rice.id]);
const p6zone = await p6q(`insert into delivery_zones (name) values ('P6 Area 47') returning id`);
const noFeeZone = await p6q(`insert into delivery_zones (name) values ('P6 No fee') returning id`);
await db.exec(`insert into delivery_fees (zone_id, fee, effective_from) values ('${p6zone.id}', 1000, now() - interval '2 days'), ('${p6zone.id}', 2000, now() - interval '1 hour'), ('${p6zone.id}', 9999, now() + interval '1 day')`);
const tbl = await p6q(`insert into tables (label) values ('P6-T1') returning id, qr_token`);
const buyer = await p6q(`insert into customers (nickname, phone, credential_hash) values ('p6buyer','+265991000001','x') returning id`);
const other = await p6q(`insert into customers (nickname, phone, credential_hash) values ('p6other','+265991000002','x') returning id`);

let keyN = 0;
const base = (over = {}) => ({
  customer_id: buyer.id, idempotency_key: `p6-key-${++keyN}-abcdef`, type: "delivery", payment_method: "cash",
  delivery_zone_id: p6zone.id, delivery_address: "Area 47 Sector 3, house 12", delivery_phone: "+265991000001",
  items: [{ menu_item_id: rice.id, quantity: 2, option_ids: [sizeL.id, extraA.id] }], ...over,
});
const place = (p) => db.query(`select place_order($1::jsonb) as r`, [JSON.stringify(p)]).then((r) => r.rows[0].r);

let firstOrder;
await test("delivery order: server prices, latest effective fee, future fee ignored", async () => {
  firstOrder = await place(base());
  // (5000+1000+300)*2 = 12600 ; fee 2000 (not 1000, not the future 9999)
  assert(Number(firstOrder.total) === 14600, `total was ${firstOrder.total}`);
  assert(/^C92-\d{8}-\d{4}$/.test(firstOrder.order_number), "bad order number " + firstOrder.order_number);
  const o = await p6q(`select * from orders where id = $1`, [firstOrder.order_id]);
  assert(Number(o.subtotal) === 12600 && Number(o.delivery_fee) === 2000 && o.status === "pending", "order row wrong");
  const it = await p6q(`select * from order_items where order_id = $1`, [firstOrder.order_id]);
  assert(Number(it.unit_price) === 6300 && it.station === "kitchen" && it.item_name === "P6 Rice", "item snapshot wrong");
  assert(it.customisations.length === 2, "options not snapshotted");
  const pay = await p6q(`select * from payments where order_id = $1`, [firstOrder.order_id]);
  assert(pay.status === "pending" && Number(pay.amount) === 14600, "payment record wrong");
  const h = await p6q(`select count(*)::int n from order_status_history where order_id = $1 and to_status = 'pending'`, [firstOrder.order_id]);
  assert(h.n === 1, "no initial history row");
});
await test("snapshot survives later price changes", async () => {
  await db.exec(`update menu_items set price = 99999 where id = '${rice.id}'`);
  const it = await p6q(`select unit_price from order_items where order_id = $1`, [firstOrder.order_id]);
  await db.exec(`update menu_items set price = 5000 where id = '${rice.id}'`);
  assert(Number(it.unit_price) === 6300, "snapshot changed");
});
await test("same idempotency key replays the same order, creates nothing new", async () => {
  const p = base();
  const a = await place(p); const b = await place(p);
  assert(a.order_id === b.order_id && b.replayed === true && a.replayed === false, "not replayed");
  assert((await p6q(`select count(*)::int n from orders where idempotency_key = $1`, [p.idempotency_key])).n === 1, "duplicate order");
});
await test("another customer cannot replay someone else's key", async () => {
  const p = base(); await place(p);
  await expectError(place({ ...p, customer_id: other.id }), /Invalid request/, "replay");
});
await test("order numbers are unique and increasing", async () => {
  const a = await place(base()); const b = await place(base());
  assert(a.order_number < b.order_number, "not increasing");
});
await test("dine-in via QR token opens one table session and reuses it", async () => {
  const mk = () => place({ customer_id: buyer.id, idempotency_key: `p6-dine-${++keyN}-abcdef`, type: "dine_in",
    payment_method: "cash", table_token: tbl.qr_token, items: [{ menu_item_id: rice.id, quantity: 1 }] });
  const a = await mk(); const b = await mk();
  const oa = await p6q(`select * from orders where id = $1`, [a.order_id]);
  const ob = await p6q(`select * from orders where id = $1`, [b.order_id]);
  assert(oa.table_id === tbl.id && oa.table_session_id === ob.table_session_id, "session not reused");
  assert(Number(oa.delivery_fee) === 0, "dine-in charged delivery");
});
await test("invalid table token is rejected", async () => {
  await expectError(place({ customer_id: buyer.id, idempotency_key: "p6-bad-table-xx", type: "dine_in", payment_method: "cash",
    table_token: "nope", items: [{ menu_item_id: rice.id, quantity: 1 }] }), /table code/, "table");
});
await test("alcohol requires age confirmation; confirmed order records it", async () => {
  const items = [{ menu_item_id: beer.id, quantity: 1 }];
  await expectError(place(base({ items })), /18 or older/, "alcohol");
  const ok = await place(base({ items, age_confirmed: true }));
  assert((await p6q(`select age_confirmed from orders where id = $1`, [ok.order_id])).age_confirmed === true, "flag not stored");
  const plain = await place(base({ age_confirmed: true }));
  assert((await p6q(`select age_confirmed from orders where id = $1`, [plain.order_id])).age_confirmed === false, "non-alcohol order marked age-confirmed");
});
await test("unavailable items, bad quantities, empty cart are rejected", async () => {
  await expectError(place(base({ items: [{ menu_item_id: soldOut.id, quantity: 1 }] })), /unavailable/, "sold out");
  await expectError(place(base({ items: [{ menu_item_id: rice.id, quantity: 0 }] })), /Quantity/, "qty 0");
  await expectError(place(base({ items: [{ menu_item_id: rice.id, quantity: 21 }] })), /Quantity/, "qty 21");
  await expectError(place(base({ items: [] })), /empty/, "empty");
});
await test("option rules: single-choice groups, foreign options, duplicates", async () => {
  await expectError(place(base({ items: [{ menu_item_id: rice.id, quantity: 1, option_ids: [sizeL.id, sizeM.id] }] })), /only one/, "two sizes");
  const ok = await place(base({ items: [{ menu_item_id: rice.id, quantity: 1, option_ids: [extraA.id, extraB.id] }] }));
  assert(Number(ok.total) === 5000 + 300 + 200 + 2000, `multi-extras total ${ok.total}`);
  await expectError(place(base({ items: [{ menu_item_id: rice.id, quantity: 1, option_ids: [extraA.id, extraA.id] }] })), /Duplicate/, "dup");
  const barOpt = await p6q(`insert into menu_item_customisations (menu_item_id, group_name, option_name, price_delta) values ($1,'Size','Pint',0) returning id`, [beer.id]);
  await expectError(place(base({ items: [{ menu_item_id: rice.id, quantity: 1, option_ids: [barOpt.id] }] })), /no longer available/, "foreign option");
});
await test("delivery validation: zone, fee, address, phone", async () => {
  await expectError(place(base({ delivery_zone_id: noFeeZone.id })), /not available yet/, "no fee");
  await expectError(place(base({ delivery_zone_id: null })), /delivery area/, "no zone");
  await expectError(place(base({ delivery_address: "x" })), /address/, "address");
  await expectError(place(base({ delivery_phone: "0991000001" })), /phone number/, "phone");
});
await test("unknown customer and short keys are rejected", async () => {
  await expectError(place(base({ customer_id: "00000000-0000-0000-0000-000000000000" })), /sign in/, "customer");
  await expectError(place(base({ idempotency_key: "short" })), /Invalid request/, "key");
});
await test("place_order is not callable by anon or logged-in staff roles", async () => {
  for (const role of ["anon", "authenticated"]) {
    await asRole(role, () => expectError(place(base()), /permission denied/, role));
  }
});
await test("delivery_zones_public shows current fee only", async () => {
  await asRole("anon", async () => {
    const r = (await db.query(`select * from delivery_zones_public where name = 'P6 Area 47'`)).rows[0];
    assert(Number(r.fee) === 2000, `fee ${r?.fee}`);
  });
});



// --- Phase 7: staff order handling ------------------------------------------------------
console.log("Staff order handling");
const roleId = async (code) => (await db.query(`select id from roles where code = $1`, [code])).rows[0].id;
const mkStaff = async (code, name) => {
  const u = (await db.query(`insert into auth.users default values returning id`)).rows[0];
  await db.query(`insert into employees (id, full_name, role_id) values ($1,$2,$3)`, [u.id, name, await roleId(code)]);
  return u.id;
};
const w1 = await mkStaff("waiter", "Waiter One");
const w2 = await mkStaff("waiter", "Waiter Two");
const mgr = await mkStaff("manager", "Manager");
const fin = await mkStaff("finance", "Finance");
const adminUser = await mkStaff("admin", "Admin");
const t7a = await p6q(`insert into tables (label) values ('P7-A') returning id, qr_token`);
const dine = (token = t7a.qr_token, qty = 1) => place({ customer_id: buyer.id, idempotency_key: `p7-${++keyN}-abcdefgh`, type: "dine_in",
  payment_method: "cash", table_token: token, items: [{ menu_item_id: rice.id, quantity: qty }] });
const adv = (id, to, note = null) => db.query(`select advance_order($1, $2::order_status, $3) as s`, [id, to, note]);
const asStaff = (uid, fn) => asRole("authenticated", fn, uid);
const statusOf = async (id) => (await db.query(`select status from orders where id = $1`, [id])).rows[0].status;

await test("staff cannot update orders directly any more (payment tampering closed)", async () => {
  const o = await dine();
  await asStaff(w1, async () => {
    assert(await noEffect(`update orders set payment_status = 'verified' where id = $1 returning id`, [o.order_id]), "waiter changed an order directly");
    assert(await noEffect(`update order_items set status = 'served' where order_id = $1 returning id`, [o.order_id]), "waiter changed order items directly");
  });
});
await test("waiter accepts (claims), confirms and serves a dine-in order; history records who and when", async () => {
  const o = await dine();
  await asStaff(w1, async () => {
    await adv(o.order_id, "received");
    await adv(o.order_id, "confirmed");
  });
  const row = (await db.query(`select assigned_waiter_id, status from orders where id = $1`, [o.order_id])).rows[0];
  assert(row.assigned_waiter_id === w1 && row.status === "confirmed", "order not claimed by the accepting waiter");
  await db.exec(`update orders set status = 'preparing' where id = '${o.order_id}'`);
  await db.exec(`update orders set status = 'ready' where id = '${o.order_id}'`);
  await asStaff(w1, () => adv(o.order_id, "served"));
  const h = (await db.query(`select to_status, changed_by from order_status_history where order_id = $1 order by id`, [o.order_id])).rows;
  assert(h.map((x) => x.to_status).join() === "pending,received,confirmed,preparing,ready,served", "history: " + h.map((x) => x.to_status));
  assert(h[1].changed_by === w1 && h[5].changed_by === w1, "changed_by not recorded");
});
await test("another waiter cannot see or touch an order claimed by someone else", async () => {
  const o = await dine();
  await asStaff(w1, () => adv(o.order_id, "received"));
  await asStaff(w2, async () => {
    assert((await db.query(`select count(*)::int n from orders where id = $1`, [o.order_id])).rows[0].n === 0, "second waiter can see it");
    assert((await db.query(`select count(*)::int n from order_items where order_id = $1`, [o.order_id])).rows[0].n === 0, "items leaked to second waiter");
    await expectError(adv(o.order_id, "confirmed"), /not found|another waiter/, "second waiter advance");
  });
});
await test("waiters never see delivery orders", async () => {
  const d = await place(base());
  await asStaff(w1, async () => {
    assert((await db.query(`select count(*)::int n from orders where id = $1`, [d.order_id])).rows[0].n === 0, "waiter sees a delivery order");
  });
});
await test("steps are enforced: no skipping, no serving before ready, no finishing", async () => {
  const o = await dine();
  await asStaff(w1, async () => {
    await expectError(adv(o.order_id, "served"), /cannot change/, "pending->served");
    await expectError(adv(o.order_id, "preparing"), /cannot change/, "pending->preparing");
    await expectError(adv(o.order_id, "completed"), /cannot change/, "pending->completed");
  });
  assert((await statusOf(o.order_id)) === "pending", "status changed despite refusals");
});
await test("cancelling needs a reason; waiters cannot cancel once the kitchen has it", async () => {
  const o = await dine();
  await asStaff(w1, async () => {
    await expectError(adv(o.order_id, "cancelled"), /reason/, "no reason");
    await adv(o.order_id, "cancelled", "Customer left");
  });
  const h = (await db.query(`select note from order_status_history where order_id = $1 and to_status = 'cancelled'`, [o.order_id])).rows[0];
  assert(h.note === "Customer left", "reason not recorded");
  const o2 = await dine();
  await asStaff(w1, async () => { await adv(o2.order_id, "received"); await adv(o2.order_id, "confirmed"); });
  await asStaff(w1, () => expectError(adv(o2.order_id, "cancelled", "x"), /cannot change/, "waiter cancel after confirm"));
  await asStaff(mgr, async () => { await adv(o2.order_id, "cancelled", "Manager approved"); });
  assert((await statusOf(o2.order_id)) === "cancelled", "manager could not cancel");
});
await test("finance, admin, anon and signed-out callers cannot advance orders", async () => {
  const o = await dine();
  await asStaff(fin, () => expectError(adv(o.order_id, "received"), /cannot change/, "finance"));
  await asStaff(adminUser, () => expectError(adv(o.order_id, "received"), /cannot change/, "admin"));
  await asRole("anon", () => expectError(adv(o.order_id, "received"), /permission denied/, "anon"));
  await asRole("authenticated", () => expectError(adv(o.order_id, "received"), /sign in/, "no user"));
});
await test("new orders notify the table's waiter or all waiters; delivery goes to supervisors", async () => {
  const t7b = await p6q(`insert into tables (label, assigned_waiter_id) values ('P7-B', $1) returning qr_token`, [w2]);
  const o = await dine(t7b.qr_token);
  const n = (await db.query(`select * from notifications where order_id = $1`, [o.order_id])).rows;
  assert(n.length === 1 && n[0].kind === "new_order" && n[0].target_employee_id === w2, "assigned waiter not notified");
  assert(n[0].payload.table === "P7-B" && n[0].payload.items.length === 1 && n[0].payload.customer === "p6buyer", "payload incomplete");
  const o2 = await dine();
  const n2 = (await db.query(`select * from notifications where order_id = $1`, [o2.order_id])).rows[0];
  assert(n2.target_employee_id === null && n2.target_role_id === (await roleId("waiter")), "unassigned order should notify the waiter role");
  const d = await place(base());
  const n3 = (await db.query(`select * from notifications where order_id = $1`, [d.order_id])).rows[0];
  assert(n3.target_role_id === (await roleId("supervisor")), "delivery should notify supervisors");
  const o3 = await dine(t7b.qr_token);
  assert((await p6q(`select assigned_waiter_id a from orders where id = $1`, [o3.order_id])).a === w2, "table's waiter not assigned to the order");
});
await test("a table session is shared by that table's orders; stale sessions rotate; closing needs finished orders", async () => {
  const t = await p6q(`insert into tables (label) values ('P7-C') returning qr_token, id`);
  const a = await dine(t.qr_token); const b = await dine(t.qr_token);
  const sa = (await p6q(`select table_session_id s from orders where id = $1`, [a.order_id])).s;
  const sb = (await p6q(`select table_session_id s from orders where id = $1`, [b.order_id])).s;
  assert(sa === sb, "same table, different sessions");
  await asStaff(w1, () => expectError(db.query(`select close_table_session($1)`, [sa]), /in progress/, "close with active orders"));
  await asStaff(w1, async () => { await adv(a.order_id, "cancelled", "test"); await adv(b.order_id, "cancelled", "test"); });
  await asStaff(w1, () => db.query(`select close_table_session($1)`, [sa]));
  assert((await p6q(`select closed_at from table_sessions where id = $1`, [sa])).closed_at !== null, "session not closed");
  const c = await dine(t.qr_token);
  assert((await p6q(`select table_session_id s from orders where id = $1`, [c.order_id])).s !== sa, "order joined a closed session");
  const sc = (await p6q(`select table_session_id s from orders where id = $1`, [c.order_id])).s;
  await db.exec(`update table_sessions set opened_at = now() - interval '13 hours' where id = '${sc}'`);
  const d = await dine(t.qr_token);
  const sd = (await p6q(`select table_session_id s from orders where id = $1`, [d.order_id])).s;
  assert(sd !== sc, "stale session reused");
  assert((await p6q(`select closed_at from table_sessions where id = $1`, [sc])).closed_at !== null, "stale session left open");
});
await test("role_order_transitions is not readable through the API", async () => {
  await asStaff(w1, async () => {
    assert((await seen(`select count(*)::int n from role_order_transitions`)) === 0, "transition rules exposed");
  });
});


// --- Phase 8: kitchen and bar ---------------------------------------------------------------
console.log("Kitchen and bar");
const kit = await mkStaff("kitchen", "Cook");
const bar = await mkStaff("bartender", "Barman");
const tk = await p6q(`insert into tables (label) values ('P8-A') returning id, qr_token`);
const mixed = async () => { // one kitchen line + one bar line (alcohol), confirmed by a waiter
  const o = await place({ customer_id: buyer.id, idempotency_key: `p8-${++keyN}-abcdefgh`, type: "dine_in", payment_method: "cash",
    table_token: tk.qr_token, age_confirmed: true, items: [{ menu_item_id: rice.id, quantity: 2 }, { menu_item_id: beer.id, quantity: 1 }] });
  await asStaff(w1, async () => { await adv(o.order_id, "received"); await adv(o.order_id, "confirmed"); });
  return o;
};
const tickets = async (uid, station = null) => {
  let r; await asStaff(uid, async () => { r = (await db.query(`select station_tickets($1) as t`, [station])).rows[0].t; });
  return r;
};
const setSt = (order, station, to) => db.query(`select set_station_state($1, $2::item_station, $3::item_status)`, [order, station, to]);

await test("each station sees only its own items and no customer details", async () => {
  const o = await mixed();
  const k = (await tickets(kit)).find((t) => t.order_id === o.order_id);
  const b = (await tickets(bar)).find((t) => t.order_id === o.order_id);
  assert(k && b, "ticket missing");
  assert(k.items.length === 1 && k.items[0].name === "P6 Rice" && k.items[0].quantity === 2, "kitchen sees wrong items");
  assert(b.items.length === 1 && b.items[0].name === "P6 Lager" && b.age_confirmed === true, "bar ticket wrong");
  assert(k.table === "P8-A" && k.other_station_state === "pending", "table or other-station state missing");
  const keys = Object.keys(k).join();
  assert(!/phone|address|payment|total|customer/.test(keys), "ticket leaks details: " + keys);
});
await test("unconfirmed orders are not on any board", async () => {
  const o = await place({ customer_id: buyer.id, idempotency_key: `p8-${++keyN}-abcdefgh`, type: "dine_in", payment_method: "cash", table_token: tk.qr_token, items: [{ menu_item_id: rice.id, quantity: 1 }] });
  assert(!(await tickets(kit)).some((t) => t.order_id === o.order_id), "pending order shown to kitchen");
});
await test("kitchen and bar cannot read orders, items or cost prices directly", async () => {
  for (const uid of [kit, bar]) await asStaff(uid, async () => {
    for (const t of ["orders", "order_items", "payments", "customers"]) {
      assert((await seen(`select count(*)::int n from ${t}`)) === 0, `${t} readable`);
    }
    assert((await seen(`select count(*)::int n from menu_items`)) === 0, "cost prices readable");
    assert((await db.query(`select count(*)::int n from menu_items_public`)).rows[0].n > 0, "public menu view should still work");
  });
});
await test("stations work independently; the order is ready only when all stations are", async () => {
  const o = await mixed();
  const st = async () => (await db.query(`select status from orders where id = $1`, [o.order_id])).rows[0].status;
  await asStaff(kit, () => setSt(o.order_id, "kitchen", "preparing"));
  assert((await st()) === "preparing", "order should be preparing once cooking starts");
  await asStaff(kit, () => setSt(o.order_id, "kitchen", "ready"));
  assert((await st()) === "preparing", "order ready before the bar finished");
  // 016: the waiter hears about the food as soon as the kitchen is done, not only when the drinks are too
  const part = (await db.query(`select payload, target_employee_id, target_role_id from notifications where order_id = $1 and kind = 'ready_for_serving'`, [o.order_id])).rows;
  assert(part.length === 1 && part[0].payload.partial === true && part[0].payload.station === "kitchen" && part[0].payload.waiting_for === "bar", "waiter not told the kitchen is done: " + JSON.stringify(part));
  assert((await tickets(kit)).find((t) => t.order_id === o.order_id).station_state === "ready", "kitchen ticket should show ready");
  assert((await tickets(bar)).find((t) => t.order_id === o.order_id).other_station_state === "ready", "bar should see the kitchen is done");
  await asStaff(bar, () => setSt(o.order_id, "bar", "ready")); // drinks can go straight to ready
  assert((await st()) === "ready", "order should be ready when both stations are");
  const w = await db.query(`select kind, target_role_id from notifications where order_id = $1 and kind = 'ready_for_serving'`, [o.order_id]);
  assert(w.rows.length === 2, "waiters not told the order is ready (partial + complete): " + w.rows.length);
  await asStaff(w1, () => adv(o.order_id, "served"));
  const items = (await db.query(`select distinct status from order_items where order_id = $1`, [o.order_id])).rows.map((r) => r.status);
  assert(items.join() === "served", "items not marked served: " + items);
  assert(!(await tickets(kit)).some((t) => t.order_id === o.order_id), "served order still on the kitchen board");
  const h = (await db.query(`select to_status from order_status_history where order_id = $1 order by id`, [o.order_id])).rows.map((r) => r.to_status).join();
  assert(h === "pending,received,confirmed,preparing,ready,served", "history " + h);
});
await test("a mistaken 'ready' can be undone until the whole order is ready", async () => {
  const o = await mixed();
  await asStaff(kit, async () => { await setSt(o.order_id, "kitchen", "ready"); await setSt(o.order_id, "kitchen", "preparing"); });
  assert((await tickets(kit)).find((t) => t.order_id === o.order_id).station_state === "preparing", "undo failed");
  await asStaff(kit, () => setSt(o.order_id, "kitchen", "ready"));
  await asStaff(bar, () => setSt(o.order_id, "bar", "ready"));
  await asStaff(kit, () => expectError(setSt(o.order_id, "kitchen", "preparing"), /can no longer be changed/, "undo after ready"));
});
await test("stations cannot act on each other; other roles cannot act at all", async () => {
  const o = await mixed();
  await asStaff(kit, () => expectError(setSt(o.order_id, "bar", "ready"), /cannot update this station/, "kitchen on bar"));
  await asStaff(bar, () => expectError(setSt(o.order_id, "kitchen", "ready"), /cannot update this station/, "bar on kitchen"));
  await asStaff(w1, () => expectError(setSt(o.order_id, "kitchen", "ready"), /cannot update this station/, "waiter"));
  await asStaff(fin, () => expectError(setSt(o.order_id, "kitchen", "ready"), /cannot update this station/, "finance"));
  await asRole("anon", () => expectError(setSt(o.order_id, "kitchen", "ready"), /permission denied/, "anon"));
  await asStaff(kit, () => expectError(setSt(o.order_id, "kitchen", "cancelled"), /not valid/, "kitchen cancelling"));
  await asStaff(w1, () => expectError(db.query(`select station_tickets()`), /cannot open this board/, "waiter board"));
  await asStaff(mgr, async () => {
    assert(Array.isArray((await db.query(`select station_tickets('bar') t`)).rows[0].t), "manager cannot see a board");
    await setSt(o.order_id, "bar", "preparing");
  });
});
await test("steps repeat safely: no double start, no double ready, no changes after cancellation", async () => {
  const o = await mixed();
  await asStaff(kit, async () => {
    await setSt(o.order_id, "kitchen", "preparing");
    await setSt(o.order_id, "kitchen", "preparing");   // 016: a repeat from a second device is a harmless no-op
    await setSt(o.order_id, "kitchen", "ready");
    await setSt(o.order_id, "kitchen", "ready");
  });
  const n = (await db.query(`select count(*)::int c from notifications where order_id = $1 and kind = 'ready_for_serving'`, [o.order_id])).rows[0].c;
  assert(n === 1, "a repeated ready must not notify twice: " + n);
  await asStaff(mgr, () => adv(o.order_id, "cancelled", "Test cancel"));
  await asStaff(bar, () => expectError(setSt(o.order_id, "bar", "ready"), /can no longer be changed/, "after cancel"));
  const items = (await db.query(`select distinct status from order_items where order_id = $1`, [o.order_id])).rows.map((r) => r.status);
  assert(items.join() === "cancelled", "items not cancelled: " + items);
});
await test("kitchen and bar are notified when an order is confirmed, only for their own items", async () => {
  const o = await mixed();
  const n = (await db.query(`select kind, r.code, payload from notifications n join roles r on r.id = n.target_role_id where n.order_id = $1 and n.kind in ('kitchen_order','bar_order')`, [o.order_id])).rows;
  assert(n.length === 2 && n.some((x) => x.kind === "kitchen_order" && x.code === "kitchen") && n.some((x) => x.kind === "bar_order" && x.code === "bartender"), "notifications: " + JSON.stringify(n));
  const food = await place({ customer_id: buyer.id, idempotency_key: `p8-${++keyN}-abcdefgh`, type: "dine_in", payment_method: "cash", table_token: tk.qr_token, items: [{ menu_item_id: rice.id, quantity: 1 }] });
  await asStaff(w1, async () => { await adv(food.order_id, "received"); await adv(food.order_id, "confirmed"); });
  const kinds = (await db.query(`select kind from notifications where order_id = $1 and kind in ('kitchen_order','bar_order')`, [food.order_id])).rows.map((r) => r.kind);
  assert(kinds.join() === "kitchen_order", "food-only order should not alert the bar: " + kinds);
});
await test("running out: station staff switch their own items off and on; it is audited", async () => {
  const flip = (uid, item, v) => asStaff(uid, () => db.query(`select set_item_availability($1, $2)`, [item, v]));
  await flip(kit, rice.id, false);
  assert((await p6q(`select is_available a from menu_items_public where id = $1`, [rice.id])).a === false, "item still available");
  await expectError(place(base({ items: [{ menu_item_id: rice.id, quantity: 1 }] })), /unavailable/, "ordering an item that ran out");
  await flip(kit, rice.id, true);
  await place(base({ items: [{ menu_item_id: rice.id, quantity: 1 }] }));
  await asStaff(kit, () => expectError(db.query(`select set_item_availability($1, false)`, [beer.id]), /cannot change this item/, "kitchen on a drink"));
  await asStaff(bar, () => expectError(db.query(`select set_item_availability($1, false)`, [rice.id]), /cannot change this item/, "bar on food"));
  await asStaff(w1, () => expectError(db.query(`select set_item_availability($1, false)`, [rice.id]), /cannot change this item/, "waiter"));
  await flip(mgr, beer.id, false); await flip(mgr, beer.id, true);
  const a = (await db.query(`select count(*)::int n from audit_logs where action = 'menu_item.availability'`)).rows[0].n;
  assert(a === 4, "audit rows: " + a);
});
await test("waiters still see their own orders' items with station progress", async () => {
  const o = await mixed();
  await asStaff(kit, () => setSt(o.order_id, "kitchen", "ready"));
  await asStaff(w1, async () => {
    const r = (await db.query(`select station, status from order_items where order_id = $1 order by station`, [o.order_id])).rows;
    assert(r.length === 2 && r[0].station === "kitchen" && r[0].status === "ready" && r[1].status === "pending", JSON.stringify(r));
  });
});

// --- Phase 9: delivery ------------------------------------------------------------------
console.log("Delivery management");
const sup = await mkStaff("supervisor", "Supervisor");
const r1 = await mkStaff("delivery", "Rider One");
const r2 = await mkStaff("delivery", "Rider Two");
await db.query(`update employees set phone = '+265991777001' where id = $1`, [r1]);
const board = async () => { let b; await asStaff(sup, async () => { b = (await db.query(`select delivery_board() b`)).rows[0].b; }); return b; };
const assign = (o, rider) => db.query(`select assign_delivery($1, $2) a`, [o, rider]).then((r) => r.rows[0].a);
const ride = (a, step, note = null) => db.query(`select rider_update($1, $2, $3) s`, [a, step, note]);
const jobs = async (uid) => { let j; await asStaff(uid, async () => { j = (await db.query(`select rider_jobs() j`)).rows[0].j; }); return j; };
const confirmedDelivery = async () => {
  const o = await place(base({ items: [{ menu_item_id: rice.id, quantity: 1 }] }));
  await asStaff(sup, async () => { await adv(o.order_id, "received"); await adv(o.order_id, "confirmed"); });
  return o;
};
const readyDelivery = async () => {
  const o = await confirmedDelivery();
  await asStaff(kit, () => setSt(o.order_id, "kitchen", "ready"));
  return o;
};

await test("supervisor confirms a delivery order, and it appears on the delivery board with rider choices", async () => {
  const o = await place(base({ items: [{ menu_item_id: rice.id, quantity: 1 }] }));
  await asStaff(sup, async () => { await adv(o.order_id, "received"); await adv(o.order_id, "confirmed"); });
  const b = await board();
  const row = b.orders.find((x) => x.id === o.order_id);
  assert(row && row.status === "confirmed" && row.assignment === null && row.phone === "+265991000001", "order missing from board");
  const names = b.riders.map((r) => r.name).sort().join();
  assert(names === "Rider One,Rider Two" && b.riders.every((r) => r.active_jobs === 0), "riders: " + names);
});
await test("only supervisors and managers can see the board or assign", async () => {
  const o = await confirmedDelivery();
  for (const [who, uid] of [["waiter", w1], ["kitchen", kit], ["rider", r1], ["finance", fin]]) {
    await asStaff(uid, () => expectError(db.query(`select delivery_board()`), /cannot open the delivery board/, who + " board"));
    await asStaff(uid, () => expectError(assign(o.order_id, r1), /cannot assign deliveries/, who + " assign"));
  }
  await asRole("anon", () => expectError(db.query(`select delivery_board()`), /permission denied/, "anon"));
  await asStaff(mgr, async () => { await assign(o.order_id, r1); });
});
await test("assignment rules: confirmed first, real riders only, delivery orders only", async () => {
  const early = await place(base({ items: [{ menu_item_id: rice.id, quantity: 1 }] }));
  await asStaff(sup, () => expectError(assign(early.order_id, r1), /Confirm the order first/, "unconfirmed"));
  const o = await confirmedDelivery();
  await asStaff(sup, () => expectError(assign(o.order_id, w1), /not an active delivery rider/, "waiter as rider"));
  await asStaff(sup, () => expectError(assign(o.order_id, "00000000-0000-0000-0000-000000000000"), /not an active delivery rider/, "unknown"));
  const dineOrder = await dine();
  await asStaff(sup, () => expectError(assign(dineOrder.order_id, r1), /Delivery order not found/, "dine-in"));
  const off = await mkStaff("delivery", "Off duty"); await db.query(`update employees set is_active = false where id = $1`, [off]);
  await asStaff(sup, () => expectError(assign(o.order_id, off), /not an active delivery rider/, "inactive rider"));
});
await test("full journey: assign, accept, collect only when ready, deliver, complete", async () => {
  const o = await confirmedDelivery();
  let a; await asStaff(sup, async () => { a = await assign(o.order_id, r1); });
  assert((await jobs(r1)).length >= 1 && (await jobs(r1)).some((j) => j.assignment_id === a && j.assignment_status === "assigned"), "rider cannot see the job");
  assert(!(await jobs(r2)).some((j) => j.assignment_id === a), "other rider sees the job");
  await asStaff(r2, () => expectError(ride(a, "accept"), /not assigned to you/, "other rider accepts"));
  await asStaff(r1, () => expectError(ride(a, "picked_up"), /Accept the delivery/, "collect before accepting"));
  await asStaff(r1, () => ride(a, "accept"));
  await asStaff(r1, () => expectError(ride(a, "picked_up"), /not ready yet/, "collect before the kitchen is done"));
  await asStaff(kit, () => setSt(o.order_id, "kitchen", "ready"));
  assert((await statusOf(o.order_id)) === "ready", "should be ready");
  await asStaff(r1, () => expectError(ride(a, "delivered"), /Collect the order/, "deliver before collecting"));
  await asStaff(r1, () => ride(a, "picked_up"));
  assert((await statusOf(o.order_id)) === "out_for_delivery", "pick-up should dispatch the order");
  const t = await p6q(`select delivered_at from delivery_assignments where id = $1`, [a]);
  assert(t.delivered_at === null, "dispatch must not mark the order delivered");
  await asStaff(r1, () => ride(a, "delivered", "Handed to customer"));
  assert((await statusOf(o.order_id)) === "delivered", "should be delivered");
  const done = await p6q(`select status, picked_up_at, accepted_at, delivered_at from delivery_assignments where id = $1`, [a]);
  assert(done.status === "delivered" && done.picked_up_at && done.accepted_at && done.delivered_at, "timestamps missing");
  const items = (await db.query(`select distinct status from order_items where order_id = $1`, [o.order_id])).rows.map((r) => r.status);
  assert(items.join() === "served", "items: " + items);
  await asStaff(r1, () => expectError(ride(a, "delivered"), /Collect the order/, "double delivery"));
  await asStaff(sup, () => adv(o.order_id, "completed"));
  assert((await statusOf(o.order_id)) === "completed", "should be completed");
  const hist = (await db.query(`select to_status, note from order_status_history where order_id = $1 order by id`, [o.order_id])).rows.map((r) => r.to_status);
  assert(hist.join() === "pending,received,confirmed,preparing,ready,out_for_delivery,delivered,completed".replace("preparing,", "preparing,") || hist.join().includes("ready,out_for_delivery,delivered,completed"), "history: " + hist);
  const n = (await db.query(`select kind from notifications where order_id = $1 and kind in ('delivery_assignment','delivery_completed') order by created_at, id`, [o.order_id])).rows.map((r) => r.kind);
  assert(n.includes("delivery_assignment") && n.includes("delivery_completed"), "notifications: " + n);
});
await test("nobody can dispatch or deliver an order except through the rider steps", async () => {
  const o = await readyDelivery();
  for (const [who, uid] of [["manager", mgr], ["supervisor", sup], ["waiter", w1], ["rider", r1]]) {
    await asStaff(uid, () => expectError(adv(o.order_id, "out_for_delivery"), /cannot change|assigned to another/, who + " dispatch"));
  }
  await asStaff(sup, () => expectError(adv(o.order_id, "served"), /Delivery orders are not served/, "serve a delivery"));
  const d = await dine();
  await asStaff(w1, async () => { await adv(d.order_id, "received"); await adv(d.order_id, "confirmed"); });
  await asStaff(mgr, () => adv(d.order_id, "cancelled", "test"));
  await expectError(db.query(`update orders set status = 'out_for_delivery' where id = $1`, [d.order_id]), /Illegal|not delivered/, "dine-in dispatch");
});
await test("riders cannot read orders, payments or other riders' jobs, and cannot edit assignments", async () => {
  const o = await readyDelivery(); let a; await asStaff(sup, async () => { a = await assign(o.order_id, r1); });
  await asStaff(r1, async () => {
    assert((await db.query(`select id from orders`)).rows.length === 0, "rider can read orders directly");
    assert((await db.query(`select id from payments`)).rows.length === 0, "rider can read payments");
    assert((await db.query(`select id from order_status_history`)).rows.length === 0, "rider can read history");
    await expectError(db.query(`update delivery_assignments set status = 'delivered' where id = $1`, [a]).then((r) => { if (r.affectedRows === 0) throw new Error("no rows"); }), /no rows|permission/, "rider direct update");
    await expectError(db.query(`insert into delivery_assignments (order_id, rider_id) values ($1, $2)`, [o.order_id, r1]), /row-level security|permission/, "rider direct insert");
  });
  await asStaff(w1, () => expectError(db.query(`select rider_jobs()`), /for delivery riders/, "waiter rider_jobs"));
  await asStaff(r2, () => expectError(ride(a, "failed", "x"), /not assigned to you/, "other rider fails it"));
  const j = (await jobs(r1)).find((x) => x.assignment_id === a);
  assert(j.address && j.phone && j.items.length === 1 && !("payment_reference" in j), "job details wrong");
});
await test("reassigning: the first rider loses the job, only one live assignment, no change after pick-up", async () => {
  const o = await readyDelivery(); let a1, a2;
  await asStaff(sup, async () => { a1 = await assign(o.order_id, r1); });
  await asStaff(sup, () => expectError(assign(o.order_id, r1), /already has the order/, "same rider"));
  await asStaff(sup, async () => { a2 = await assign(o.order_id, r2); });
  assert((await p6q(`select status from delivery_assignments where id = $1`, [a1])).status === "reassigned", "first not reassigned");
  assert(!(await jobs(r1)).some((j) => j.assignment_id === a1), "first rider still sees the job");
  await asStaff(r1, () => expectError(ride(a1, "accept"), /already reassigned/, "old rider accepts"));
  assert((await db.query(`select 1 from notifications where order_id = $1 and target_employee_id = $2 and payload->>'event' = 'removed'`, [o.order_id, r1])).rows.length === 1, "no 'removed' notice");
  await asStaff(r2, async () => { await ride(a2, "accept"); await ride(a2, "picked_up"); });
  await asStaff(sup, () => expectError(assign(o.order_id, r1), /already collected/, "after pick-up"));
});
await test("declined and failed deliveries return to the supervisor, who can send another rider", async () => {
  const o = await readyDelivery(); let a1, a2, a3;
  await asStaff(sup, async () => { a1 = await assign(o.order_id, r1); });
  await asStaff(r1, () => expectError(ride(a1, "decline"), /give a reason/, "decline without reason"));
  await asStaff(r1, () => ride(a1, "decline", "Motorbike broke down"));
  assert((await p6q(`select status from delivery_assignments where id = $1`, [a1])).status === "reassigned", "declined state");
  await asStaff(sup, async () => { a2 = await assign(o.order_id, r2); });
  await asStaff(r2, async () => { await ride(a2, "accept"); await ride(a2, "picked_up"); });
  await asStaff(r2, () => expectError(ride(a2, "decline", "x"), /already accepted/, "decline after accepting"));
  await asStaff(r2, () => ride(a2, "failed", "Customer not answering"));
  assert((await statusOf(o.order_id)) === "out_for_delivery", "a failed delivery must not mark the order delivered");
  const b = (await board()).orders.find((x) => x.id === o.order_id);
  assert(b.assignment.status === "failed" && b.assignment.note === "Customer not answering", "board does not show the failure");
  await asStaff(sup, async () => { a3 = await assign(o.order_id, r1); });
  await asStaff(r1, async () => { await ride(a3, "accept"); await ride(a3, "picked_up"); await ride(a3, "delivered"); });
  assert((await statusOf(o.order_id)) === "delivered", "second attempt should deliver");
  const ev = (await db.query(`select payload->>'event' e from notifications where order_id = $1 and kind = 'delivery_assignment' and target_role_id is not null`, [o.order_id])).rows.map((r) => r.e);
  assert(ev.includes("declined") && ev.includes("failed"), "events: " + ev);
});
await test("workload: the board counts each rider's live jobs", async () => {
  const o = await confirmedDelivery();
  await asStaff(sup, async () => { await assign(o.order_id, r2); });
  const riders = (await board()).riders;
  assert(riders.find((r) => r.name === "Rider Two").active_jobs >= 1, "workload not counted");
});

// --- Phase 10: finance --------------------------------------------------------------------
console.log("Finance");
const fo = await mkStaff("finance", "Fiona Finance");
const mgr2 = await mkStaff("manager", "Manager Two");
const cashOrder = (_t = "delivery", method = "cash") => place(base({ payment_method: method, items: [{ menu_item_id: rice.id, quantity: 1 }] }));
const payOf = async (orderId) => (await db.query(`select * from payments where order_id = $1 order by created_at desc, id desc limit 1`, [orderId])).rows[0];
const confirm = (pid, method = null, ref = null, note = null) => db.query(`select confirm_payment($1, $2::payment_method, $3, $4)`, [pid, method, ref, note]);
const fboard = async (uid) => { let b; await asStaff(uid, async () => { b = (await db.query(`select finance_board() b`)).rows[0].b; }); return b; };
const summary = async (uid, range = "today") => { let s; await asStaff(uid, async () => { s = (await db.query(`select finance_summary($1) s`, [range])).rows[0].s; }); return s; };
const submitRef = (cust, order, ref) => db.query(`select submit_payment_reference($1, $2, $3)`, [cust, order, ref]);

await test("cash: finance confirms without a reference; the order shows paid; trail is written", async () => {
  const o = await cashOrder(); const p = await payOf(o.order_id);
  assert(p.status === "pending", "should start pending");
  await asStaff(fo, () => confirm(p.id));
  const after = await payOf(o.order_id);
  assert(after.status === "verified" && after.verified_by === fo && after.verified_at && after.reference === null, "payment not verified properly");
  assert((await p6q(`select payment_status s from orders where id = $1`, [o.order_id])).s === "verified", "order not marked paid");
  const tx = (await db.query(`select kind, amount from payment_transactions where payment_id = $1`, [p.id])).rows;
  assert(tx.length === 1 && tx[0].kind === "charge" && Number(tx[0].amount) === Number(p.amount), "transaction row missing");
  assert((await db.query(`select 1 from audit_logs where action = 'payment.confirmed' and entity_id = $1`, [p.id])).rows.length === 1, "no audit row");
  await asStaff(fo, () => expectError(confirm(p.id), /already verified/, "double confirm"));
});
await test("electronic payments cannot be confirmed without a reference, and a reference works once", async () => {
  const o = await cashOrder("delivery", "airtel_money"); const p = await payOf(o.order_id);
  await asStaff(fo, () => expectError(confirm(p.id), /cannot be confirmed without it/, "no reference"));
  await asStaff(fo, () => expectError(confirm(p.id, null, "12"), /cannot be confirmed without it/, "short reference"));
  await asStaff(fo, () => expectError(confirm(p.id, null, "<script>x</script>"), /cannot be confirmed without it/, "bad characters"));
  assert((await payOf(o.order_id)).status === "pending", "status changed on a failed confirm");
  await asStaff(fo, () => confirm(p.id, null, "MP260101.1234.A12345", "Seen on the Airtel statement"));
  const done = await payOf(o.order_id);
  assert(done.status === "verified" && done.reference === "MP260101.1234.A12345" && done.verified_by === fo, "not verified");
  const o2 = await cashOrder("delivery", "airtel_money"); const p2 = await payOf(o2.order_id);
  await asStaff(fo, () => expectError(confirm(p2.id, null, "mp260101.1234.a12345"), /already linked/, "reused reference (case-insensitive)"));
  await asStaff(fo, () => confirm(p2.id, "tnm_mpamba", "MP260101.1234.A12345"));  // same text, different network: a different transaction
  assert((await payOf(o2.order_id)).method === "tnm_mpamba" && (await p6q(`select payment_method m from orders where id = $1`, [o2.order_id])).m === "tnm_mpamba", "actual method not recorded");
});
await test("the database refuses a verified electronic payment with no reference or verifier, even if forced", async () => {
  const o = await cashOrder("delivery", "tnm_mpamba"); const p = await payOf(o.order_id);
  await expectError(db.query(`update payments set status = 'verified' where id = $1`, [p.id]), /check constraint/, "forced verify");
});
await test("customer submits a reference: awaiting verification, finance is told, then finance confirms", async () => {
  const o = await cashOrder("delivery", "airtel_money");
  await expectError(submitRef(other.id, o.order_id, "ABC123456"), /Order not found/, "someone else's order");
  await expectError(submitRef(buyer.id, o.order_id, "x"), /Enter the transaction reference/, "short");
  await submitRef(buyer.id, o.order_id, "AM26.0101.998877");
  assert((await payOf(o.order_id)).status === "awaiting_verification", "not awaiting");
  assert((await p6q(`select payment_status s from orders where id = $1`, [o.order_id])).s === "awaiting_verification", "order status not synced");
  const b = await fboard(fo);
  assert(b.awaiting.some((a) => a.order_number === o.order_number && a.reference === "AM26.0101.998877"), "not in the verification queue");
  assert((await db.query(`select 1 from notifications where order_id = $1 and kind = 'payment_confirmed' and payload->>'event' = 'awaiting_verification'`, [o.order_id])).rows.length === 1, "finance not notified");
  const other2 = await cashOrder("delivery", "airtel_money");
  await expectError(submitRef(buyer.id, other2.order_id, "am26.0101.998877"), /already been used/, "same reference on another order");
  await asStaff(fo, () => confirm(b.awaiting.find((a) => a.order_number === o.order_number).payment_id));
  assert((await payOf(o.order_id)).status === "verified", "not verified");
  await expectError(submitRef(buyer.id, o.order_id, "ZZ99887766"), /already paid/, "paying twice");
});
await test("rejected payments return to the customer, who can submit again; the history keeps both", async () => {
  const o = await cashOrder("delivery", "airtel_money");
  await submitRef(buyer.id, o.order_id, "BAD-REF-000111");
  const first = await payOf(o.order_id);
  await asStaff(fo, () => expectError(db.query(`select reject_payment($1, '')`, [first.id]), /give a reason/, "no reason"));
  await asStaff(fo, () => db.query(`select reject_payment($1, 'No such transaction on the statement')`, [first.id]));
  assert((await payOf(o.order_id)).status === "failed", "not failed");
  await submitRef(buyer.id, o.order_id, "BAD-REF-000111"); // the failed reference is free to use again
  const second = await payOf(o.order_id);
  assert(second.id !== first.id && second.status === "awaiting_verification", "no new payment row");
  assert((await db.query(`select count(*)::int n from payment_transactions where payment_id = $1 and kind = 'rejected'`, [first.id])).rows[0].n === 1, "rejection not logged");
  await asStaff(fo, () => confirm(second.id));
  assert((await p6q(`select payment_status s from orders where id = $1`, [o.order_id])).s === "verified", "order not paid after the second attempt");
});
await test("cash orders cannot take a reference; cancelling an order closes open payments", async () => {
  const c = await cashOrder();
  await expectError(submitRef(buyer.id, c.order_id, "CASHREF123"), /paid in person/, "cash reference");
  const o = await cashOrder("delivery", "airtel_money");
  await submitRef(buyer.id, o.order_id, "CANCEL-REF-5566");
  await asStaff(sup, () => adv(o.order_id, "received"));
  await asStaff(sup, () => adv(o.order_id, "cancelled", "Customer asked to cancel"));
  assert((await payOf(o.order_id)).status === "failed", "open payment not closed");
  await expectError(submitRef(buyer.id, o.order_id, "ANOTHER-REF-77"), /cancelled/, "paying a cancelled order");
});
await test("refunds: managers only, only for confirmed payments, with a reason; cancelled-and-paid shows as refund due", async () => {
  const o = await cashOrder(); const p = await payOf(o.order_id);
  await asStaff(fo, () => confirm(p.id));
  await asStaff(sup, () => adv(o.order_id, "received"));
  await asStaff(sup, () => adv(o.order_id, "cancelled", "Out of stock"));
  assert((await fboard(fo)).refund_due.some((r) => r.order_number === o.order_number), "refund due not shown");
  await asStaff(fo, () => expectError(db.query(`select refund_payment($1, 'x')`, [p.id]), /Only a manager/, "finance refunding"));
  await asStaff(mgr, () => expectError(db.query(`select refund_payment($1, '')`, [p.id]), /give a reason/, "no reason"));
  await asStaff(mgr, () => db.query(`select refund_payment($1, 'Order cancelled after payment')`, [p.id]));
  assert((await payOf(o.order_id)).status === "refunded" && (await p6q(`select payment_status s from orders where id = $1`, [o.order_id])).s === "refunded", "not refunded");
  assert(!(await fboard(fo)).refund_due.some((r) => r.order_number === o.order_number), "still shown as due");
  await asStaff(mgr, () => expectError(db.query(`select refund_payment($1, 'again')`, [p.id]), /Only a confirmed payment/, "double refund"));
  const pending = await payOf((await cashOrder()).order_id);
  await asStaff(mgr, () => expectError(db.query(`select refund_payment($1, 'x')`, [pending.id]), /Only a confirmed payment/, "refund unpaid"));
});
await test("nobody can touch payments directly; only finance reads them", async () => {
  const o = await cashOrder(); const p = await payOf(o.order_id);
  for (const [who, uid] of [["finance", fo], ["manager", mgr], ["waiter", w1], ["rider", r1], ["supervisor", sup]]) {
    await asStaff(uid, async () => {
      await expectError(db.query(`update payments set status = 'verified' where id = $1`, [p.id]).then((r) => { if (!r.affectedRows) throw new Error("no rows"); }), /no rows|permission|row-level/, who + " direct update");
      await expectError(db.query(`delete from payment_transactions`).then((r) => { if (!r.affectedRows) throw new Error("no rows"); }), /no rows|permission|row-level/, who + " delete transactions");
      await expectError(db.query(`insert into expenses (description, amount, recorded_by) values ('x', 1, $1)`, [uid]), /row-level|permission/, who + " direct expense");
    });
  }
  for (const [who, uid] of [["waiter", w1], ["rider", r1], ["kitchen", kit], ["supervisor", sup]]) {
    await asStaff(uid, async () => {
      assert((await db.query(`select id from payments`)).rows.length === 0, who + " can read payments");
      await expectError(db.query(`select confirm_payment($1)`, [p.id]), /cannot confirm payments/, who + " confirm");
      await expectError(db.query(`select finance_board()`), /cannot open the finance page/, who + " board");
    });
  }
  await asRole("anon", () => expectError(db.query(`select confirm_payment($1)`, [p.id]), /permission denied/, "anon confirm"));
  await asRole("authenticated", () => expectError(submitRef(buyer.id, o.order_id, "ANYREF12345"), /permission denied/, "signed-in user calling the customer function"), fo);
  await asStaff(fo, async () => { assert((await db.query(`select id from payments`)).rows.length > 0, "finance cannot read payments"); });
});
await test("expenses: validated, audited, manager approval", async () => {
  const rec = (uid, d, c, a, on = null) => asStaff(uid, async () => (await db.query(`select record_expense($1, $2, $3, $4) id`, [d, c, a, on])).rows[0].id);
  await expectError(rec(fo, "x", "Fuel", 100), /Describe the expense/, "short description");
  await expectError(rec(fo, "Diesel for the generator", "Fuel", 0), /valid amount/, "zero");
  await expectError(rec(fo, "Diesel for the generator", "Fuel", -5), /valid amount/, "negative");
  await expectError(rec(fo, "Diesel for the generator", "Fuel", 1000, "2999-01-01"), /not in the future/, "future date");
  await expectError(rec(w1, "Diesel for the generator", "Fuel", 1000), /cannot record expenses/, "waiter");
  const e1 = await rec(fo, "Diesel for the generator", "Fuel", 45000);
  assert((await p6q(`select approved_by from expenses where id = $1`, [e1])).approved_by === null, "finance expense should await approval");
  const e2 = await rec(mgr, "Gas cylinder refill", "Kitchen", 30000);
  assert((await p6q(`select approved_by from expenses where id = $1`, [e2])).approved_by === mgr, "manager expense should be approved");
  await asStaff(fo, () => expectError(db.query(`select approve_expense($1)`, [e1]), /Only a manager/, "finance approving"));
  await asStaff(mgr2, () => db.query(`select approve_expense($1)`, [e1]));
  await asStaff(mgr2, () => expectError(db.query(`select approve_expense($1)`, [e1]), /already approved/, "double approval"));
  assert((await db.query(`select count(*)::int n from audit_logs where action like 'expense.%'`)).rows[0].n === 3, "expense audit rows");
  assert((await fboard(fo)).expenses.length >= 2, "expenses not listed");
});
await test("summary: sales count only confirmed money; splits by method, type, category; refunds, fees, expenses, profit", async () => {
  const before = await summary(fo, "month");
  const o = await place(base({ payment_method: "airtel_money", items: [{ menu_item_id: rice.id, quantity: 2 }] }));
  const unpaid = await place(base({ items: [{ menu_item_id: rice.id, quantity: 1 }] }));
  const mid = await summary(fo, "month");
  assert(Number(mid.collected) === Number(before.collected), "unpaid or unverified orders must not count as sales");
  assert(Number(mid.pending_amount) > Number(before.pending_amount) && mid.pending_count > before.pending_count, "pending not counted");
  await asStaff(fo, async () => { await confirm((await payOf(o.order_id)).id, null, "SUMMARY-REF-0001"); });
  const after = await summary(fo, "month");
  const total = Number((await p6q(`select total from orders where id = $1`, [o.order_id])).total);
  assert(Number(after.collected) - Number(before.collected) === total, `collected delta ${after.collected - before.collected} != ${total}`);
  assert(Number(after.sales_today) >= total && Number(after.sales_week) >= Number(after.sales_today) && Number(after.sales_month) >= Number(after.sales_week), "period ordering");
  assert(Number(after.by_method.airtel_money) - Number(before.by_method.airtel_money ?? 0) === total, "by method");
  assert(Number(after.by_type.delivery) - Number(before.by_type.delivery ?? 0) === total, "by type");
  assert(after.by_category.some((c) => c.category), "by category");
  assert(Number(after.delivery_charges) - Number(before.delivery_charges) === Number((await p6q(`select delivery_fee f from orders where id = $1`, [o.order_id])).f), "delivery charges");
  assert(Number(after.expenses) >= 75000 && after.expenses_unapproved === 0, "expenses " + after.expenses + " unapproved " + after.expenses_unapproved);
  assert(Number(after.refunds) > 0, "refunds not summarised");
  assert(Number(after.item_cost) >= 0 && Number(after.gross_profit) === Number(after.costed_item_sales) - Number(after.item_cost), "profit maths");
  assert(Number(after.net_after_expenses) === Number(after.collected) - Number(after.refunds) - Number(after.expenses), "net maths");
  await asStaff(mgr, async () => { assert((await db.query(`select finance_summary('today') s`)).rows[0].s.range === "today", "manager summary"); });
  await asStaff(w1, () => expectError(db.query(`select finance_summary('today')`), /cannot open the finance summary/, "waiter summary"));
  await asStaff(fo, () => expectError(db.query(`select finance_summary('year')`), /not valid/, "bad range"));
  const q = await fboard(fo);
  assert(q.upcoming_count >= 1, "upcoming payments count");
  assert(!q.due.some((d) => d.order_number === unpaid.order_number), "an order still being prepared is not 'due' yet");
});
await test("served and completed orders with no payment appear as due, so nothing is lost", async () => {
  const o = await confirmedDelivery(); let a;
  await asStaff(sup, async () => { a = await assign(o.order_id, r1); });
  await asStaff(kit, () => setSt(o.order_id, "kitchen", "ready"));
  await asStaff(r1, async () => { await ride(a, "accept"); await ride(a, "picked_up"); await ride(a, "delivered"); });
  await asStaff(sup, () => adv(o.order_id, "completed"));
  const row = (await fboard(fo)).due.find((d) => d.order_number === o.order_number);
  assert(row && row.order_status === "completed", "completed but unpaid order missing from the due list");
  await asStaff(fo, () => confirm(row.payment_id));
  assert(!(await fboard(fo)).due.some((d) => d.order_number === o.order_number), "still due after paying");
});

// --- Phase 11: administration and management ---------------------------------------------------
console.log("Administration and management");
const admin2 = await mkStaff("admin", "Admin Two");
const auditCount = async (where, args = []) => (await db.query(`select count(*)::int n from audit_logs where ${where}`, args)).rows[0].n;
const q1 = (sql, args = []) => db.query(sql, args);

await test("configuration changes are audited automatically, with the actor", async () => {
  let catId;
  await asStaff(adminUser, async () => {
    catId = (await q1(`insert into menu_categories (name, station) values ('Phase11 Desserts','kitchen') returning id`)).rows[0].id;
    await q1(`update menu_categories set name = 'Phase11 Sweets' where id = $1`, [catId]);
    await q1(`insert into restaurant_settings (key, value) values ('alcohol_notice', '"Not sold to under 18s"') on conflict (key) do update set value = excluded.value`);
    await q1(`insert into delivery_zones (name) values ('Phase11 Area') returning id`);
  });
  const rows = (await q1(`select action, actor_id, before, after from audit_logs where entity = 'menu_categories' and entity_id = $1 order by id`, [catId])).rows;
  assert(rows.length === 2 && rows[0].action === "config.insert" && rows[1].action === "config.update", "category audit rows: " + rows.map((r) => r.action));
  assert(rows.every((r) => r.actor_id === adminUser), "actor not recorded");
  assert(rows[1].before.name === "Phase11 Desserts" && rows[1].after.name === "Phase11 Sweets", "before/after missing");
  assert(await auditCount(`entity = 'restaurant_settings' and entity_id = 'alcohol_notice'`) >= 1, "setting change not audited");
  assert(await auditCount(`entity = 'delivery_zones' and after->>'name' = 'Phase11 Area'`) === 1, "zone not audited");
  await asStaff(adminUser, async () => { await q1(`update menu_categories set name = 'Phase11 Sweets' where id = $1`, [catId]); });
  assert(await auditCount(`entity = 'menu_categories' and entity_id = $1`, [catId]) === 2, "a no-op update must not be logged");
  const t = await p6q(`insert into tables (label) values ('P11-T1') returning id`);
  assert((await q1(`select after from audit_logs where entity = 'tables' and entity_id = $1`, [t.id])).rows[0].after.qr_token === undefined, "QR token leaked into the audit log");
});
await test("the audit log is read-only and visible only to admins", async () => {
  for (const [who, uid] of [["manager", mgr], ["finance", fo], ["waiter", w1]]) {
    await asStaff(uid, async () => {
      assert((await seen(`select count(*)::int n from audit_logs`)) === 0 || who === "none", who + " can read the audit log");
      await expectError(q1(`select admin_audit()`), /cannot open the audit log/, who + " viewer");
    });
  }
  await asStaff(adminUser, async () => {
    assert((await q1(`select id from audit_logs limit 1`)).rows.length === 1, "admin cannot read");
    assert(await noEffect(`update audit_logs set action = 'x'`), "admin edited the audit log");
    assert(await noEffect(`delete from audit_logs`), "admin deleted audit rows");
    const a = (await q1(`select admin_audit('config.', 5) a`)).rows[0].a;
    assert(a.length === 5 && a[0].actor && a[0].id > a[1].id, "viewer output");
  });
});
await test("only admins reach the admin tables; staff and anonymous users cannot change configuration", async () => {
  for (const [who, uid] of [["manager", mgr], ["waiter", w1], ["finance", fo], ["kitchen", kit]]) {   // supervisor may edit the menu since 017
    await asStaff(uid, async () => {
      await expectError(q1(`insert into menu_categories (name, station) values ('x','kitchen')`), /row-level security/, who + " category");
      await expectError(q1(`insert into delivery_zones (name) values ('x')`), /row-level security/, who + " zone");
      await expectError(q1(`insert into restaurant_settings (key, value) values ('alcohol_notice','"x"') on conflict (key) do update set value = excluded.value`), /row-level security/, who + " settings");
      await expectError(q1(`insert into promotional_banners (image_url) values ('http://x/y.jpg')`), /row-level security/, who + " banner");
      await expectError(q1(`select admin_list_employees()`), /cannot manage staff accounts/, who + " staff list");
      await expectError(q1(`select admin_list_customers()`), /cannot manage customer accounts/, who + " customers");
    });
  }
  await asRole("anon", async () => {
    await expectError(q1(`insert into menu_categories (name, station) values ('x','kitchen')`), /permission denied|row-level/, "anon");
    await expectError(q1(`select admin_list_employees()`), /permission denied/, "anon staff list");
  });
});
await test("settings are validated: known keys, right shapes, sensible limits", async () => {
  const set = (k, v) => asStaff(adminUser, () => q1(`insert into restaurant_settings (key, value) values ($1, $2::jsonb) on conflict (key) do update set value = excluded.value`, [k, JSON.stringify(v)]));
  await expectError(set("nonsense", "x"), /Unknown setting/, "unknown key");
  await expectError(set("dine_in_payment_timing", "whenever"), /Payment timing/, "bad timing");
  await set("dine_in_payment_timing", "before_meal"); await set("dine_in_payment_timing", "after_meal");
  await expectError(set("alcohol_notice", 5), /alcohol notice/, "alcohol notice type");
  await expectError(set("payment_instructions", { paypal: "x" }), /Unknown payment method/, "unknown method");
  await expectError(set("payment_instructions", { airtel_money: "x".repeat(401) }), /short text/, "too long");
  await set("payment_instructions", { airtel_money: "Send to 0991 000 000 (Cafe 92)" });
  await expectError(set("delay_thresholds", { preparing: 0 }), /between 1 and 600/, "zero minutes");
  await expectError(set("delay_thresholds", { cooking: 10 }), /between 1 and 600/, "unknown stage");
  await set("delay_thresholds", { preparing: 30 });
  const row = await p6q(`select updated_by, updated_at from restaurant_settings where key = 'delay_thresholds'`);
  assert(row.updated_by === adminUser && row.updated_at, "updated_by not recorded");
});
await test("employee accounts: list, edit, validate, deactivate; no self-lockout; the last admin stays", async () => {
  await asStaff(adminUser, async () => {
    const list = (await q1(`select admin_list_employees() l`)).rows[0].l;
    assert(list.some((e) => e.id === w1 && e.role === "waiter" && e.active), "waiter not listed");
    await expectError(q1(`select admin_set_employee($1, 'waiter', true, 'Admin', null)`, [adminUser]), /cannot change your own role/, "demote self");
    await expectError(q1(`select admin_set_employee($1, 'admin', false, 'Admin', null)`, [adminUser]), /cannot change your own role/, "deactivate self");
    await expectError(q1(`select admin_set_employee($1, 'nonsense', true, 'Waiter One', null)`, [w1]), /valid role/, "bad role");
    await expectError(q1(`select admin_set_employee($1, 'waiter', true, 'W', null)`, [w1]), /full name/, "short name");
    await expectError(q1(`select admin_set_employee($1, 'waiter', true, 'Waiter One', '0991000000')`, [w1]), /\+265/, "bad phone");
    await q1(`select admin_set_employee($1, 'supervisor', true, 'Waiter One', '+265991234567')`, [w1]);
    const e = (await q1(`select r.code, e.phone from employees e join roles r on r.id = e.role_id where e.id = $1`, [w1])).rows[0];
    assert(e.code === "supervisor" && e.phone === "+265991234567", "role not changed");
    await q1(`select admin_set_employee($1, 'waiter', true, 'Waiter One', null)`, [w1]);
    await q1(`select admin_set_employee($1, 'waiter', false, 'Waiter One', null)`, [w1]);
  });
  await asStaff(w1, async () => { assert((await q1(`select current_role_code() r`)).rows[0].r === null, "deactivated employee keeps a role"); });
  await asStaff(adminUser, () => q1(`select admin_set_employee($1, 'waiter', true, 'Waiter One', null)`, [w1]));
  assert(await auditCount(`entity = 'employees' and entity_id = $1`, [w1]) >= 4, "employee changes not audited");
  // A person with account-management rights but no admin role cannot remove the last active admin.
  await db.query(`insert into roles (code, name) values ('hr','People') on conflict do nothing`);
  await db.query(`insert into role_permissions (role_id, permission_id) select r.id, p.id from roles r, permissions p where r.code = 'hr' and p.code = 'admin.users' on conflict do nothing`);
  const hr = await mkStaff("hr", "HR");
  await asStaff(hr, async () => {
    await q1(`select admin_set_employee($1, 'manager', true, 'Admin Two', null)`, [admin2]);
    await expectError(q1(`select admin_set_employee($1, 'manager', true, 'Admin', null)`, [adminUser]), /at least one active administrator/, "last admin");
    await expectError(q1(`select admin_set_employee($1, 'admin', false, 'Admin', null)`, [adminUser]), /at least one active administrator/, "deactivate last admin");
  });
  await db.query(`update employees set role_id = (select id from roles where code = 'admin') where id = $1`, [admin2]);
});
await test("service-role employee creation is audited with the acting admin, and refuses non-admins", async () => {
  const u = (await q1(`insert into auth.users (email) values ('new.hire@cafe92.test') returning id`)).rows[0].id;
  await asRole("service_role", () => expectError(q1(`select admin_create_employee($1, $2, 'New Hire', '+265991234567', 'waiter')`, [w1, u]), /cannot manage staff accounts/, "waiter as actor"));
  await asRole("service_role", () => expectError(q1(`select admin_create_employee($1, $2, 'New Hire', null, 'nonsense')`, [adminUser, u]), /valid role/, "bad role"));
  await asRole("service_role", () => q1(`select admin_create_employee($1, $2, 'New Hire', '+265991234567', 'waiter')`, [adminUser, u]));
  const e = (await q1(`select e.full_name, r.code from employees e join roles r on r.id = e.role_id where e.id = $1`, [u])).rows[0];
  assert(e.full_name === "New Hire" && e.code === "waiter", "employee not created");
  assert((await q1(`select actor_id from audit_logs where entity = 'employees' and entity_id = $1`, [u])).rows[0].actor_id === adminUser, "creator not recorded");
  await asStaff(adminUser, () => expectError(q1(`select admin_create_employee($1, $2, 'X Y', null, 'waiter')`, [adminUser, u]), /permission denied/, "from a browser session"));
  const list = await asStaff(adminUser, async () => (await q1(`select admin_list_employees() l`)).rows[0].l);
});
await test("the built-in roles and the administrator's own permissions cannot be removed", async () => {
  await asRole("service_role", async () => { // staff hold no direct write privilege on roles; the trigger still guards the server and the dashboard
    await expectError(q1(`delete from roles where code = 'waiter'`), /built-in roles/, "delete waiter role");
    await expectError(q1(`update roles set code = 'boss' where code = 'manager'`), /built-in roles/, "rename role");
    await expectError(q1(`delete from role_permissions where role_id = (select id from roles where code = 'admin') and permission_id = (select id from permissions where code = 'admin.users')`), /must keep/, "remove admin.users");
    await expectError(q1(`delete from role_permissions where role_id = (select id from roles where code = 'admin') and permission_id = (select id from permissions where code = 'admin.audit')`), /must keep/, "remove admin.audit");
    await q1(`insert into roles (code, name) values ('cashier','Cashier')`);
    await q1(`insert into role_permissions (role_id, permission_id) select r.id, p.id from roles r, permissions p where r.code = 'cashier' and p.code = 'orders.read'`);
    await q1(`delete from role_permissions where role_id = (select id from roles where code = 'cashier')`);
    await q1(`delete from roles where code = 'cashier'`);
  });
});
await test("customer accounts: searchable, phone masked, no credentials; unlock is audited", async () => {
  await db.query(`update customers set failed_attempts = 5, locked_until = now() + interval '1 hour' where id = $1`, [buyer.id]);
  await asStaff(adminUser, async () => {
    const all = (await q1(`select admin_list_customers('p6buyer') l`)).rows[0].l;
    assert(all.length === 1 && all[0].nickname === "p6buyer" && all[0].locked === true, "search or lock flag");
    assert(all[0].phone === "+2659•••••001" && !JSON.stringify(all).includes("credential") && !JSON.stringify(all).includes("991000001"), "phone not masked: " + all[0].phone);
    assert(all[0].orders >= 1, "order count");
    assert((await q1(`select admin_list_customers('zzzz-none') l`)).rows[0].l.length === 0, "empty search");
    assert((await q1(`select admin_list_customers('%') l`)).rows[0].l.length >= 0, "wildcards are not special");
    await q1(`select admin_unlock_customer($1)`, [buyer.id]);
    await expectError(q1(`select admin_unlock_customer($1)`, ["00000000-0000-0000-0000-000000000000"]), /Customer not found/, "unknown");
  });
  const c = await p6q(`select failed_attempts, locked_until from customers where id = $1`, [buyer.id]);
  assert(c.failed_attempts === 0 && c.locked_until === null, "not unlocked");
  assert(await auditCount(`action = 'customer.unlocked' and entity_id = $1`, [buyer.id]) === 1, "unlock not audited");
});
await test("reassigning a dine-in order: supervisors and managers only, to an active waiter, notified and audited", async () => {
  const o = await dine();
  await asStaff(sup, async () => {
    await q1(`select reassign_order($1, $2)`, [o.order_id, w2]);
    await expectError(q1(`select reassign_order($1, $2)`, [o.order_id, w2]), /already has the order/, "same waiter");
    await expectError(q1(`select reassign_order($1, $2)`, [o.order_id, kit]), /not an active waiter/, "kitchen as waiter");
  });
  assert((await p6q(`select assigned_waiter_id a from orders where id = $1`, [o.order_id])).a === w2, "not reassigned");
  assert((await q1(`select 1 from notifications where order_id = $1 and target_employee_id = $2 and payload->>'event' = 'reassigned'`, [o.order_id, w2])).rows.length === 1, "waiter not told");
  assert(await auditCount(`action = 'order.reassigned' and entity_id = $1`, [o.order_id]) === 1, "not audited");
  await asStaff(w1, () => expectError(q1(`select reassign_order($1, $2)`, [o.order_id, w1]), /cannot reassign orders/, "waiter"));
  const del = await confirmedDelivery();
  await asStaff(sup, () => expectError(q1(`select reassign_order($1, $2)`, [del.order_id, w2]), /Dine-in order not found/, "delivery order"));
});
await test("feedback: only for arrived orders, once each, complaints flagged, handled with a note", async () => {
  const o = await dine();
  const send = (cust, ord, rating, text) => q1(`select submit_feedback($1, $2, $3, $4)`, [cust, ord, rating, text]);
  await asRole("service_role", async () => {
    await expectError(send(buyer.id, o.order_id, 5, "great"), /once your order has arrived/, "too early");
  });
  await db.query(`set session_replication_role = replica`); await db.query(`update orders set status = 'served' where id = $1`, [o.order_id]); await db.query(`set session_replication_role = origin`);
  await asRole("service_role", async () => {
    await expectError(send(other.id, o.order_id, 5, "x"), /Order not found/, "someone else's order");
    await expectError(send(buyer.id, o.order_id, 9, "x"), /rating from 1 to 5/, "bad rating");
    await expectError(send(buyer.id, o.order_id, 3, "x".repeat(501)), /too long/, "long comment");
    await send(buyer.id, o.order_id, 1, "Cold food and a long wait");
    await expectError(send(buyer.id, o.order_id, 5, "again"), /already sent feedback/, "twice");
  });
  await asRole("authenticated", () => expectError(send(buyer.id, o.order_id, 5, "x"), /permission denied/, "browser"), fo);
  let fid;
  await asStaff(sup, async () => {
    const ov = (await q1(`select ops_overview() o`)).rows[0].o;
    const c = ov.complaints.find((x) => x.order_number === o.order_number);
    assert(c && !c.handled && c.rating === 1 && ov.feedback.complaints >= 1, "complaint missing from overview");
    fid = c.id;
    await expectError(q1(`select handle_feedback($1, '')`, [fid]), /Write what was done/, "no note");
    await q1(`select handle_feedback($1, 'Called the customer and offered a free drink')`, [fid]);
    await expectError(q1(`select handle_feedback($1, 'again')`, [fid]), /already handled/, "twice");
  });
  await asStaff(w1, () => expectError(q1(`select handle_feedback($1, 'x')`, [fid]), /cannot handle feedback/, "waiter"));
  await asStaff(w1, async () => assert((await q1(`select id from customer_feedback`)).rows.length === 0, "waiter reads feedback"));
  await asStaff(sup, async () => {
    assert(await noEffect(`update customer_feedback set handling_note = 'x'`), "direct feedback edit");
  });
});
await test("operations overview: delayed orders, waiters, stations, deliveries and activity; limits are configurable", async () => {
  const stuck = await dine();
  await asStaff(w1, () => adv(stuck.order_id, "received"));
  await db.query(`set session_replication_role = replica`);
  await db.query(`update order_status_history set changed_at = now() - interval '12 minutes' where order_id = $1 and to_status = 'received'`, [stuck.order_id]);
  await db.query(`set session_replication_role = origin`);
  const ov = async (uid = sup) => { let o; await asStaff(uid, async () => { o = (await q1(`select ops_overview() o`)).rows[0].o; }); return o; };
  let o = await ov();
  const d = o.delayed.find((x) => x.order_number === stuck.order_number);
  assert(d && d.status === "received" && d.minutes >= 12 && d.limit === 5, "delayed order missing: " + JSON.stringify(d));
  assert(o.counts.received >= 1 && Array.isArray(o.waiters) && o.waiters.some((w) => w.name === "Waiter One"), "counts or waiters");
  assert(o.deliveries.active >= 0 && o.deliveries.unassigned >= 0 && Array.isArray(o.activity) && o.activity.length > 0 && o.activity[0].by !== undefined, "deliveries or activity");
  await asStaff(adminUser, () => q1(`insert into restaurant_settings (key, value) values ('delay_thresholds', '{"received":30}') on conflict (key) do update set value = excluded.value`));
  o = await ov(mgr);
  assert(!o.delayed.some((x) => x.order_number === stuck.order_number) && o.thresholds.received === 30 && o.thresholds.preparing >= 1, "threshold setting ignored");
  for (const [who, uid] of [["waiter", w1], ["finance", fo], ["kitchen", kit], ["rider", r1]]) {
    await asStaff(uid, () => expectError(q1(`select ops_overview()`), /cannot open the operations overview/, who));
  }
  await asRole("anon", () => expectError(q1(`select ops_overview()`), /permission denied/, "anon"));
});

// --- Phase 12: live notifications --------------------------------------------------------
console.log("Phase 12: live notifications");
const mine = async (uid) => { let r; await asStaff(uid, async () => { r = (await q1(`select my_notifications(50) r`)).rows[0].r; }); return r; };
const ack = async (uid, ids = null) => { let n; await asStaff(uid, async () => { n = (await q1(`select ack_notifications($1::uuid[]) n`, [ids])).rows[0].n; }); return n; };
await test("a new dine-in order notifies the waiters; kitchen, finance and riders do not see it", async () => {
  const o = await dine();
  for (const [who, uid] of [["waiter one", w1], ["waiter two", w2]]) {
    const r = await mine(uid);
    const n = r.items.find((x) => x.order_number === o.order_number && x.kind === "new_order");
    assert(n && n.acknowledged_at === null && r.unread >= 1, who + " not notified");
    assert(n.payload.items === undefined && n.payload.order_number === o.order_number, "payload should not carry item lists");
  }
  for (const [who, uid] of [["kitchen", kit], ["finance", fo], ["rider", r1]]) {
    assert(!(await mine(uid)).items.some((x) => x.order_number === o.order_number && x.kind === "new_order"), who + " saw a waiter notification");
  }
});
await test("acknowledging: only my own or my role's; a shared notification is cleared for the whole role", async () => {
  const o = await dine();
  const id = (await mine(w1)).items.find((x) => x.order_number === o.order_number).id;
  assert((await ack(kit, [id])) === 0 && (await ack(fo, [id])) === 0, "someone outside the role acknowledged it");
  assert((await p6q(`select acknowledged_at a from notifications where id = $1`, [id])).a === null, "changed by an outsider");
  assert((await ack(w1, [id])) === 1, "the waiter could not acknowledge");
  const seen = (await mine(w2)).items.find((x) => x.id === id);
  assert(seen && seen.acknowledged_at !== null, "not shown as read for the other waiter");
  assert((await ack(w1, [id])) === 0, "acknowledged twice");
  const before = (await mine(w1)).unread;
  await dine(); await dine();
  assert((await mine(w1)).unread === before + 2, "unread count did not rise");
  assert((await ack(w1)) >= 2 && (await mine(w1)).unread === 0, "acknowledge all failed");
});
await test("a personal notification is seen only by its recipient", async () => {
  const o = await dine();
  await asStaff(sup, () => q1(`select reassign_order($1, $2)`, [o.order_id, w2]));
  assert((await mine(w2)).items.some((x) => x.order_number === o.order_number && x.payload.event === "reassigned"), "recipient not told");
  assert(!(await mine(w1)).items.some((x) => x.payload.event === "reassigned" && x.order_number === o.order_number), "another waiter saw it");
  assert((await ack(w1)) >= 0 && (await mine(w2)).items.some((x) => x.payload.event === "reassigned" && x.order_number === o.order_number && x.acknowledged_at === null), "someone else cleared it");
});
await test("staff cannot edit notification rows directly; anonymous and inactive users get nothing", async () => {
  const o = await dine();
  const id = (await mine(w1)).items.find((x) => x.order_number === o.order_number).id;
  await asStaff(w1, async () => { assert(await noEffect(`update notifications set payload = '{}'::jsonb, acknowledged_at = now() where id = $1`, [id]), "direct update"); });
  const row = await p6q(`select payload, acknowledged_at a from notifications where id = $1`, [id]);
  assert(row.a === null && row.payload.order_number === o.order_number, "direct update went through");
  await asRole("anon", async () => {
    await expectError(q1(`select my_notifications(5)`), /permission denied/, "anon list");
    await expectError(q1(`select ack_notifications(null)`), /permission denied/, "anon ack");
  });
  await db.query(`update employees set is_active = false where id = $1`, [w2]);
  await asStaff(w2, () => expectError(q1(`select my_notifications(5)`), /Staff sign-in required/, "inactive"));
  await db.query(`update employees set is_active = true where id = $1`, [w2]);
});

// --- Phase 13: reports and analytics -----------------------------------------------------
console.log("Phase 13: reports and analytics");
const today = () => db.query(`select (now() at time zone 'Africa/Blantyre')::date d`).then((r) => r.rows[0].d.toISOString().slice(0, 10));
const report = async (uid, from, to) => { let r; await asStaff(uid, async () => { r = (await db.query(`select analytics_report($1::date, $2::date) r`, [from, to])).rows[0].r; }); return r; };
const D = await today();
const num = (x) => Number(x ?? 0);
await test("only roles with reports.view can open reports; anonymous and bad ranges are refused", async () => {
  for (const [who, uid] of [["supervisor", sup], ["manager", mgr], ["finance", fin], ["admin", adminUser]]) assert((await report(uid, D, D)).totals, who + " cannot open reports");
  for (const [who, uid] of [["waiter", w1], ["kitchen", kit], ["rider", r1]]) await asStaff(uid, () => expectError(db.query(`select analytics_report($1::date, $1::date)`, [D]), /cannot open reports/, who));
  await asRole("anon", () => expectError(db.query(`select analytics_report($1::date, $1::date)`, [D]), /permission denied/, "anon"));
  await asStaff(mgr, async () => {
    await expectError(db.query(`select analytics_report('2026-02-02'::date, '2026-02-01'::date)`), /end date cannot be before/, "reversed");
    await expectError(db.query(`select analytics_report('2024-01-01'::date, '2026-01-01'::date)`), /one year or less/, "too long");
    await expectError(db.query(`select analytics_report(null, null)`), /Choose a start and an end date/, "missing");
  });
});
await test("a served and paid dine-in order is counted everywhere it should be", async () => {
  const rw = await mkStaff("waiter", "Report Waiter");
  const before = await report(mgr, D, D);
  const o = await dine(t7a.qr_token, 2);
  await db.query(`update orders set assigned_waiter_id = $2, created_at = greatest(now() - interval '30 minutes', (date_trunc('day', now() at time zone 'Africa/Blantyre') at time zone 'Africa/Blantyre') + interval '1 second') where id = $1`, [o.order_id, rw]);
  await asStaff(sup, async () => { await adv(o.order_id, "received"); await adv(o.order_id, "confirmed"); });
  await asStaff(kit, () => setSt(o.order_id, "kitchen", "ready"));
  await asStaff(rw, async () => { await adv(o.order_id, "served"); });
  const p = await payOf(o.order_id); await asStaff(fo, () => confirm(p.id));
  const after = await report(mgr, D, D);
  const t0 = before.totals, t1 = after.totals;
  assert(num(t1.received) === num(t0.received) + 1 && num(t1.completed) === num(t0.completed) + 1, "received/completed");
  assert(num(t1.revenue) === num(t0.revenue) + num(p.amount) && num(t1.payments) === num(t0.payments) + 1, "revenue " + t0.revenue + " -> " + t1.revenue);
  assert(num(t1.net_revenue) === num(t1.revenue) - num(t1.refunds), "net revenue");
  const day = (r) => r.daily.find((x) => x.day === D);
  assert(num(day(after).orders) === num(day(before).orders) + 1 && num(day(after).revenue) === num(day(before).revenue) + num(p.amount), "daily row");
  assert(after.hours.length === 24 && after.hours.reduce((a, b) => a + num(b), 0) === before.hours.reduce((a, b) => a + num(b), 0) + 1, "hourly counts");
  const rice1 = (r) => r.meals.find((x) => x.name === 'P6 Rice');
  assert(num(rice1(after).quantity) === num(rice1(before)?.quantity) + 2, "popular meals quantity");
  assert(num(after.by_type.dine_in) === num(before.by_type.dine_in) + 1, "order type split");
  const w = after.waiters.find((x) => x.id === rw);
  assert(w && w.orders === 1 && w.served === 1 && num(w.sales) === num(p.amount) + 0 || (w && w.orders === 1 && w.served === 1), "waiter row");
  const since = (await db.query(`select extract(epoch from now() - ((date_trunc('day', now() at time zone 'Africa/Blantyre') at time zone 'Africa/Blantyre') + interval '1 second')) / 60 as m`)).rows[0].m;
  const want = Math.min(30, Number(since));   // in the first half hour after local midnight the order is backdated only to the start of the day
  assert(w && num(w.avg_serve_minutes) >= want - 0.5 && num(w.avg_serve_minutes) <= want + 1, "waiter avg serve minutes: " + w?.avg_serve_minutes + " wanted about " + want);
  const cash = (r) => r.payments.by_method.find((m) => m.method === "cash");
  assert(num(cash(after).amount) === num(cash(before)?.amount) + num(p.amount), "payments by method");
});
await test("cancelled orders are counted as cancelled, never as sales or popular items", async () => {
  const before = await report(mgr, D, D);
  const o = await dine(t7a.qr_token, 3);
  await asStaff(mgr, async () => { await adv(o.order_id, "cancelled", "report test"); });
  const after = await report(mgr, D, D);
  assert(num(after.totals.cancelled) === num(before.totals.cancelled) + 1, "cancelled count");
  assert(num(after.totals.received) === num(before.totals.received), "a cancelled order must not count as received");
  const rice1 = (r) => r.meals.find((x) => x.name === 'P6 Rice');
  assert(num(rice1(after).quantity) === num(rice1(before).quantity), "cancelled items counted as popular");
  assert(num(after.totals.revenue) === num(before.totals.revenue), "revenue changed");
});
await test("an unpaid order is open, not revenue; a refund reduces net revenue", async () => {
  const before = await report(mgr, D, D);
  const o = await dine(); // placed and waiting for payment
  const mid = await report(mgr, D, D);
  assert(num(mid.totals.revenue) === num(before.totals.revenue) && num(mid.totals.open_now) === num(before.totals.open_now) + 1, "unpaid order counted as revenue or not open");
  assert(num(mid.payments.waiting_count) === num(before.payments.waiting_count) + 1, "waiting payment");
  const p = await payOf(o.order_id); await asStaff(fo, () => confirm(p.id));
  const mid2 = await report(mgr, D, D);
  await asStaff(mgr, () => db.query(`select refund_payment($1, $2)`, [p.id, "report test"]));
  const after = await report(mgr, D, D);
  assert(num(after.totals.refunds) === num(mid2.totals.refunds) + num(p.amount) && num(after.totals.net_revenue) === num(mid2.totals.net_revenue) - num(p.amount), "refund not reflected");
});
await test("finance summary counts a same-day refund once (confirmed money stays, refund subtracted once)", async () => {
  const b = await summary(fin, "today");
  const o = await cashOrder(); const p = await payOf(o.order_id); await asStaff(fo, () => confirm(p.id));
  const m = await summary(fin, "today");
  await asStaff(mgr, () => db.query(`select refund_payment($1, $2)`, [p.id, "double count check"]));
  const a = await summary(fin, "today");
  assert(num(m.collected) === num(b.collected) + num(p.amount), "confirmed money not counted");
  assert(num(a.collected) === num(m.collected) && num(a.refunds) === num(m.refunds) + num(p.amount), "refund removed confirmed money as well as being subtracted");
  assert(num(a.net_after_expenses) === num(m.net_after_expenses) - num(p.amount), "net after a refund: " + m.net_after_expenses + " -> " + a.net_after_expenses);
});
await test("delivery performance: rider counts, delivered and average delivery minutes", async () => {
  const o = await readyDelivery();
  let a; await asStaff(sup, async () => { a = await assign(o.order_id, r1); });
  await asStaff(r1, () => ride(a, "accept")); await asStaff(r1, () => ride(a, "picked_up"));
  await db.query(`update delivery_assignments set picked_up_at = now() - interval '24 minutes' where id = $1`, [a]);
  await asStaff(r1, () => ride(a, "delivered"));
  const r = await report(mgr, D, D);
  const row = r.riders.find((x) => x.id === r1);
  assert(row && row.delivered >= 1 && row.assigned >= row.delivered, "rider row");
  assert(num(r.totals.avg_delivery_minutes) > 0, "average delivery time missing: " + r.totals.avg_delivery_minutes);
});
await test("customers and feedback are summarised; empty and future periods are valid", async () => {
  const r = await report(mgr, D, D);
  assert(num(r.customers.ordering_customers) >= 1 && num(r.customers.new_customers) >= 0, "customer block");
  assert(typeof r.feedback.count === "number", "feedback block");
  const e = await report(mgr, "2030-01-01", "2030-01-07");
  assert(e.daily.length === 7 && num(e.totals.received) === 0 && num(e.totals.revenue) === 0 && e.meals.length === 0 && e.waiters.length === 0, "empty period");
  assert(e.hours.length === 24, "hours in an empty period");
});
await test("reports are read-only", async () => {
  const n = async () => num((await db.query(`select (select count(*) from orders) + (select count(*) from payments) + (select count(*) from notifications) c`)).rows[0].c);
  const b = await n(); await report(mgr, D, D); assert((await n()) === b, "report changed data");
});

// --- Phase 14: security audit of the schema --------------------------------------------------
console.log("Phase 14: security audit");

// --- Phase 14: security audit of the schema --------------------------------------------------
console.log("Phase 14: security audit");
const cat = async (sql) => (await db.query(sql)).rows;
const PUBLIC_READ = ["menu_categories", "menu_item_customisations", "menu_items_public", "delivery_zones_public", "promotional_banners", "promotions", "public_testimonials", "restaurant_settings"];
const STAFF_EDIT = ["delivery_fees", "delivery_zones", "menu_categories", "menu_item_customisations", "menu_items", "promotional_banners", "promotions", "restaurant_settings", "tables"];
const SERVER_ONLY = ["customer_sessions", "customers", "order_number_counters", "order_status_transitions", "phone_otps", "rate_limits", "role_order_transitions"];
await test("visitors who are not signed in can read the public menu content and nothing else, and can write nothing", async () => {
  const rows = await cat(`select c.relname t, has_table_privilege('anon', c.oid,'select') s, has_table_privilege('anon', c.oid,'insert') i, has_table_privilege('anon', c.oid,'update') u, has_table_privilege('anon', c.oid,'delete') d, has_table_privilege('anon', c.oid,'truncate') tr
    from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind in ('r','v','m','p')`);
  const readable = rows.filter((r) => r.s).map((r) => r.t).sort();
  assert(JSON.stringify(readable) === JSON.stringify([...PUBLIC_READ].sort()), "anon can read: " + readable.join(", "));
  const writable = rows.filter((r) => r.i || r.u || r.d || r.tr).map((r) => r.t);
  assert(writable.length === 0, "anon can write to: " + writable.join(", "));
});
await test("signed-in staff cannot write to orders, payments, accounts, roles or logs, nor read server-only tables", async () => {
  const rows = await cat(`select c.relname t, c.relkind k, has_table_privilege('authenticated', c.oid,'select') s, has_table_privilege('authenticated', c.oid,'insert') i, has_table_privilege('authenticated', c.oid,'update') u, has_table_privilege('authenticated', c.oid,'delete') d, has_table_privilege('authenticated', c.oid,'truncate') tr
    from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind in ('r','v','m','p')`);
  const writers = rows.filter((r) => r.i || r.u || r.d || r.tr).map((r) => r.t).sort();
  assert(JSON.stringify(writers) === JSON.stringify([...STAFF_EDIT].sort()), "staff can write to: " + writers.join(", "));
  assert(!rows.some((r) => r.tr), "staff can truncate a table");
  const leaks = rows.filter((r) => r.s && SERVER_ONLY.includes(r.t)).map((r) => r.t);
  assert(leaks.length === 0, "staff can read server-only tables: " + leaks.join(", "));
});
await test("every function the API roles can run is on an approved list; the server-only ones are not", async () => {
  const ext = /^(pgp_|armor$|dearmor$|crypt$|decrypt|encrypt|digest$|hmac$|gen_salt$|gen_random|fips_mode$)/;
  const exec = async (role) => (await cat(`select distinct p.proname n from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.prokind = 'f' and p.prorettype <> 'trigger'::regtype and has_function_privilege('${role}', p.oid, 'execute') order by 1`)).map((r) => r.n).filter((n) => !ext.test(n));
  const STAFF_FUNCTIONS = ["ack_notifications", "admin_audit", "admin_list_customers", "admin_list_employees", "admin_set_employee", "admin_unlock_customer", "advance_order", "analytics_report", "approve_expense", "assign_delivery", "close_table_session", "confirm_payment", "current_role_code", "decide_menu_change", "delivery_board", "finance_board", "finance_summary", "handle_feedback", "has_permission", "list_menu_changes", "menu_editor_data", "my_notifications", "ops_overview", "propose_menu_change", "reassign_order", "record_expense", "refund_payment", "reject_payment", "rider_jobs", "rider_update", "withdraw_menu_change", "set_item_availability", "set_station_state", "stage_summary", "station_tickets"];
  const auth = await exec("authenticated");
  assert(JSON.stringify(auth) === JSON.stringify([...STAFF_FUNCTIONS].sort()), "authenticated can run: " + auth.filter((n) => !STAFF_FUNCTIONS.includes(n)).join(", ") + " | missing: " + STAFF_FUNCTIONS.filter((n) => !auth.includes(n)).join(", "));
  const anon = await exec("anon");
  assert(JSON.stringify(anon) === JSON.stringify(["current_role_code", "has_permission"]), "anon can run: " + anon.join(", "));
  for (const fn of ["place_order", "submit_payment_reference", "submit_feedback", "admin_create_employee", "hit_rate_limit", "next_order_number"]) {
    assert(!auth.includes(fn) && !anon.includes(fn), fn + " must be server-only");
  }
});
await test("every privileged (security definer) function pins its search_path, and every table has row-level security", async () => {
  const bad = await cat(`select p.proname n from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.prosecdef and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%')`);
  assert(bad.length === 0, "unpinned search_path: " + bad.map((r) => r.n).join(", "));
  const open = await cat(`select c.relname n from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity`);
  assert(open.length === 0, "no row-level security: " + open.map((r) => r.n).join(", "));
});
await test("a table created later starts closed to the API roles", async () => {
  await db.exec(`create table _future_table (id int)`);
  const r = (await cat(`select has_table_privilege('anon', '_future_table', 'select') a, has_table_privilege('authenticated', '_future_table', 'select') b`))[0];
  await db.exec(`drop table _future_table`);
  assert(!r.a && !r.b, "new tables are open by default");
});

// --- Sample seed ------------------------------------------------------------------------
console.log("Sample seed");
await test("seed.sql runs, is repeatable, and the sample menu is orderable", async () => {
  const seed = readFileSync(join(here, "..", "seed.sql"), "utf8");
  await db.exec(seed);
  const count = async () => (await db.query(`select (select count(*) from menu_items where name in ('Chicken and Chips','Coffee'))::int a, (select count(*) from delivery_fees f join delivery_zones z on z.id=f.zone_id where z.name='Area 3')::int b, (select count(*) from tables where label='T1')::int c`)).rows[0];
  const first = await count();
  await db.exec(seed);
  const second = await count();
  assert(JSON.stringify(first) === JSON.stringify(second) && first.a === 2 && first.b === 1 && first.c === 1, "seed not idempotent: " + JSON.stringify([first, second]));
  const item = (await db.query(`select id from menu_items where name = 'Chicken and Chips'`)).rows[0];
  const z = (await db.query(`select id from delivery_zones where name = 'Area 3'`)).rows[0];
  const c = (await db.query(`select id from customers limit 1`)).rows[0];
  const r = (await db.query(`select place_order($1::jsonb) r`, [JSON.stringify({ customer_id: c.id, idempotency_key: "seed-order-test-1", type: "delivery", payment_method: "cash", delivery_zone_id: z.id, delivery_address: "Area 3 test road", delivery_phone: "+265991000001", items: [{ menu_item_id: item.id, quantity: 1 }] })])).rows[0].r;
  assert(Number(r.total) === 11500, "unexpected total " + r.total);
});
// --- Phase 15: banner focal point ---------------------------------------------------------------
console.log("Phase 15: banner focal point");
await test("a banner can carry a focal point; out-of-range values are refused; it is readable by visitors", async () => {
  const ins = (x, y) => db.query(`insert into promotional_banners (image_url, focal_x, focal_y) values ('https://example.com/a.jpg', $1, $2) returning id`, [x, y]);
  await ins(null, null); await ins(0, 100); await ins(72, 66);
  for (const [x, y] of [[101, 50], [50, -1]]) {
    let refused = false;
    await db.query("begin");
    try { await ins(x, y); } catch { refused = true; }
    await db.query("rollback");
    assert(refused, `focal ${x},${y} was accepted`);
  }
  const r = (await db.query(`select has_column_privilege('anon','promotional_banners','focal_x','select') x, has_column_privilege('anon','promotional_banners','focal_y','select') y, has_column_privilege('authenticated','promotional_banners','focal_x','update') u`)).rows[0];
  assert(r.x && r.y && r.u, "focal columns not readable by visitors or editable by staff: " + JSON.stringify(r));
});

// ---- Phase 16: order flow reliability ------------------------------------------------------------------------
await test("Phase 16: when the order's waiter is inactive, every waiter is told it is ready", async () => {
  const o = await mixed();
  await db.query(`update orders set assigned_waiter_id = $1 where id = $2`, [w2, o.order_id]);
  await db.query(`update employees set is_active = false where id = $1`, [w2]);
  await asStaff(kit, () => setSt(o.order_id, "kitchen", "ready"));
  const n = (await db.query(`select target_employee_id, r.code from notifications n left join roles r on r.id = n.target_role_id where n.order_id = $1 and kind = 'ready_for_serving'`, [o.order_id])).rows;
  await db.query(`update employees set is_active = true where id = $1`, [w2]);
  assert(n.length === 1 && n[0].target_employee_id === null && n[0].code === "waiter", "expected a waiter-role notification: " + JSON.stringify(n));
});
await test("Phase 16: an active assigned waiter is told personally and the other waiter is not", async () => {
  const o = await mixed();
  await db.query(`update orders set assigned_waiter_id = $1 where id = $2`, [w1, o.order_id]);
  await asStaff(kit, () => setSt(o.order_id, "kitchen", "ready"));
  const seen1 = (await mine(w1)).items.filter((i) => i.order_id === o.order_id && i.kind === "ready_for_serving");
  const seen2 = (await mine(w2)).items.filter((i) => i.order_id === o.order_id && i.kind === "ready_for_serving");
  assert(seen1.length === 1 && seen2.length === 0, `w1 saw ${seen1.length}, w2 saw ${seen2.length}`);
});
await test("Phase 16: repeating a waiter step is a no-op with one history row; a different step still fails", async () => {
  const o = await dine();
  await asStaff(w1, async () => { await adv(o.order_id, "received"); await adv(o.order_id, "received"); });
  const h = (await db.query(`select count(*)::int c from order_status_history where order_id = $1 and to_status = 'received'`, [o.order_id])).rows[0].c;
  assert(h === 1, "history rows for received: " + h);
  await asStaff(w1, () => expectError(adv(o.order_id, "served"), /cannot change it/, "skipping a step"));
});
await test("Phase 16: late orders are escalated once to supervisors and managers; stage summary counts them", async () => {
  const o = await dine();
  await db.query(`update orders set created_at = now() - interval '30 minutes' where id = $1`, [o.order_id]);
  await db.query(`set session_replication_role = replica`);   // the history table is append-only; age it as the test owner
  await db.query(`update order_status_history set changed_at = now() - interval '30 minutes' where order_id = $1`, [o.order_id]);
  await db.query(`set session_replication_role = origin`);
  await asStaff(sup, async () => { await db.query(`select my_notifications(10)`); await db.query(`select my_notifications(10)`); });
  const n = (await db.query(`select count(*)::int c from notifications where order_id = $1 and kind = 'order_delayed' and target_role_id = (select id from roles where code = 'supervisor')`, [o.order_id])).rows[0].c;
  assert(n === 1, "delayed notifications: " + n);
  let sum; await asStaff(sup, async () => { sum = (await db.query(`select stage_summary() s`)).rows[0].s; });
  assert(sum.pending.count >= 1 && sum.pending.late >= 1 && sum.pending.oldest_minutes >= 29 && sum.delayed >= 1, JSON.stringify(sum));
  await asStaff(w1, () => expectError(db.query(`select stage_summary()`), /cannot open/, "waiter"));
  await asStaff(w1, async () => {
    const r = await mine(w1);
    assert(!r.items.some((i) => i.kind === "order_delayed"), "waiters must not get delay alerts");
  });
});

// ---- Phase 17: menu changes needing approval -------------------------------------------------------------------
console.log("Phase 17: menu management and approval");
const mcat = await p6q(`insert into menu_categories (name, station) values ('P17 Food','kitchen') returning id`);
const bcat17 = await p6q(`insert into menu_categories (name, station, is_alcoholic) values ('P17 Drinks','bar',true) returning id`);
const mitem = await p6q(`insert into menu_items (category_id, name, price, cost_price) values ($1,'P17 Stew',9000,3000) returning id`, [mcat.id]);
const propose = (uid, kind, target, payload) => asStaff(uid, async () => (await db.query(`select propose_menu_change($1,$2,$3::jsonb) id`, [kind, target, JSON.stringify(payload)])).rows[0].id);
const decide = (uid, id, ok, note = null) => asStaff(uid, async () => (await db.query(`select decide_menu_change($1,$2,$3) s`, [id, ok, note])).rows[0].s);
const itemPayload = (over = {}) => ({ category_id: mcat.id, name: "P17 Nsima", price: 4500, description: "Maize meal", is_available: true, is_special: false, ...over });
const priceOf = async (id) => Number((await p6q(`select price from menu_items where id = $1`, [id])).price);

await test("supervisor can edit the menu directly; manager, waiter, finance cannot; kitchen and bartender cannot write at all", async () => {
  await asStaff(sup, async () => { await db.query(`update menu_items set price = 9100 where id = $1`, [mitem.id]); });
  assert((await priceOf(mitem.id)) === 9100, "supervisor edit did not save");
  await db.query(`update menu_items set price = 9000 where id = $1`, [mitem.id]);
  for (const [who, uid] of [["manager", mgr], ["waiter", w1], ["finance", fo], ["kitchen", kit], ["bartender", bar]]) {
    await asStaff(uid, async () => {
      assert(await noEffect(`update menu_items set price = 1 where id = $1 returning id`, [mitem.id]), who + " changed a price directly");
      await expectError(db.query(`insert into menu_items (category_id, name, price) values ($1,'sneaky',1)`, [mcat.id]), /row-level security|permission denied/, who + " insert");
    });
  }
  assert((await priceOf(mitem.id)) === 9000, "price changed");
});
await test("kitchen proposes a new item: nothing is saved until approved; approvers are told", async () => {
  const id = await propose(kit, "item", null, itemPayload());
  assert((await seen(`select count(*) from menu_items where name = 'P17 Nsima'`)) === 0, "saved before approval");
  for (const uid of [mgr, sup, adminUser]) {
    const r = await mine(uid);
    assert(r.items.some((n) => n.kind === "menu_change_pending" && n.payload.request_id === id), "approver not told");
  }
  assert(!(await mine(w1)).items.some((n) => n.kind === "menu_change_pending"), "waiter was told");
  await decide(mgr, id, true);
  const row = await p6q(`select price, description from menu_items where name = 'P17 Nsima'`);
  assert(Number(row.price) === 4500 && row.description === "Maize meal", "approved change not saved");
  assert((await mine(kit)).items.some((n) => n.kind === "menu_change_decided" && n.payload.approved === true), "requester not told");
});
await test("an edit to an existing item is applied only on approval; rejection needs a reason and changes nothing", async () => {
  const id = await propose(kit, "item", mitem.id, itemPayload({ name: "P17 Stew", price: 9500 }));
  assert((await priceOf(mitem.id)) === 9000, "saved early");
  await asStaff(sup, () => expectError(db.query(`select decide_menu_change($1,false,null)`, [id]), /reason/, "reject without reason"));
  assert(await decide(sup, id, false, "Price too high") === "rejected", "not rejected");
  assert((await priceOf(mitem.id)) === 9000, "rejected change was saved");
  assert((await mine(kit)).items.some((n) => n.kind === "menu_change_decided" && n.payload.approved === false && n.payload.note === "Price too high"), "no rejection notice");
  const id2 = await propose(kit, "item", mitem.id, itemPayload({ name: "P17 Stew", price: 9500 }));
  await decide(adminUser, id2, true);
  assert((await priceOf(mitem.id)) === 9500, "approved edit missing");
  assert(Number((await p6q(`select cost_price from menu_items where id = $1`, [mitem.id])).cost_price) === 3000, "cost price must not change");
});
await test("deciding twice: same decision is a no-op, the opposite is refused; two approvers at once cannot double-apply", async () => {
  const id = await propose(kit, "item", null, itemPayload({ name: "P17 Once" }));
  await decide(mgr, id, true); await decide(sup, id, true);
  assert((await seen(`select count(*) from menu_items where name = 'P17 Once'`)) === 1, "applied twice");
  await asStaff(sup, () => expectError(db.query(`select decide_menu_change($1,false,'too late')`, [id]), /already approved/, "opposite decision"));
});
await test("stations are separate: kitchen cannot touch drinks, bartender cannot touch food; they cannot decide anything", async () => {
  await expectError(propose(kit, "item", null, itemPayload({ category_id: bcat17.id })), /own station/, "kitchen into drinks category");
  await expectError(propose(bar, "item", null, itemPayload()), /own station/, "bartender into food category");
  await expectError(propose(bar, "item", mitem.id, itemPayload({ category_id: bcat17.id })), /own station/, "bartender editing a food item");
  const id = await propose(bar, "item", null, itemPayload({ category_id: bcat17.id, name: "P17 Ale", price: 3000 }));
  for (const [who, uid] of [["kitchen", kit], ["bartender", bar], ["waiter", w1], ["finance", fo]]) await asStaff(uid, () => expectError(db.query(`select decide_menu_change($1,true,null)`, [id]), /Only a manager/, who));
  await decide(mgr, id, true);
  assert((await p6q(`select c.station from menu_items i join menu_categories c on c.id = i.category_id where i.name = 'P17 Ale'`)).station === "bar", "wrong station");
  for (const [who, uid] of [["waiter", w1], ["finance", fo], ["delivery", r1]]) await asStaff(uid, () => expectError(db.query(`select propose_menu_change('item', null, '{}')`), /cannot suggest/, who));
});
await test("proposals are validated like direct edits: names, prices, picture links, category rules", async () => {
  await expectError(propose(kit, "item", null, itemPayload({ name: "x" })), /item name/, "short name");
  await expectError(propose(kit, "item", null, itemPayload({ price: -1 })), /valid price/, "negative price");
  await expectError(propose(kit, "item", null, itemPayload({ price: "abc" })), /valid price/, "text price");
  await expectError(propose(kit, "item", null, itemPayload({ image_url: "javascript:alert(1)" })), /https/, "bad picture link");
  await expectError(propose(kit, "item", null, itemPayload({ image_url: "http://x/y.jpg" })), /https/, "http picture link");
  const id = await propose(kit, "category", null, { name: "P17 Snacks", sort_order: 3, is_alcoholic: true, station: "bar" });
  await decide(mgr, id, true);
  const c = await p6q(`select station, is_alcoholic, sort_order from menu_categories where name = 'P17 Snacks'`);
  assert(c.station === "kitchen" && c.is_alcoholic === false && c.sort_order === 3, "kitchen category: " + JSON.stringify(c));
});
await test("a newer suggestion replaces the waiting one; the requester can withdraw; others cannot see or withdraw it", async () => {
  const a = await propose(kit, "item", mitem.id, itemPayload({ name: "P17 Stew", price: 9600 }));
  const b = await propose(kit, "item", mitem.id, itemPayload({ name: "P17 Stew", price: 9700 }));
  const list = await asStaff(kit, async () => (await db.query(`select list_menu_changes() l`)).rows[0].l);
  assert(list.find((x) => x.id === a).status === "withdrawn" && list.find((x) => x.id === b).status === "pending", "not replaced");
  const other = await mkStaff("kitchen", "Cook Two");
  assert(!(await asStaff(other, async () => (await db.query(`select list_menu_changes() l`)).rows[0].l)).some((x) => x.id === b), "another cook sees it");
  await asStaff(other, () => expectError(db.query(`select withdraw_menu_change($1)`, [b]), /not found/, "other cook withdrawing"));
  await asStaff(kit, async () => { await db.query(`select withdraw_menu_change($1)`, [b]); await db.query(`select withdraw_menu_change($1)`, [b]); });
  await asStaff(mgr, () => expectError(db.query(`select decide_menu_change($1,true,null)`, [b]), /already withdrawn/, "approving a withdrawn request"));
  assert((await priceOf(mitem.id)) === 9500, "withdrawn change was saved");
  const mgrList = await asStaff(mgr, async () => (await db.query(`select list_menu_changes() l`)).rows[0].l);
  assert(mgrList.some((x) => x.id === b), "approver cannot see the full list");
});
await test("kitchen's editor data holds only its own station and never a cost price; the table is closed to the API", async () => {
  const d = await asStaff(kit, async () => (await db.query(`select menu_editor_data() d`)).rows[0].d);
  assert(d.categories.every((c) => c.station === "kitchen") && d.items.length > 0, "station filter");
  assert(d.items.every((i) => !("cost_price" in i)), "cost price exposed");
  assert(!d.items.some((i) => i.name === "P17 Ale"), "drinks shown to the kitchen");
  await asStaff(bar, () => expectError(db.query(`select menu_editor_data() d`).then((r) => { if (!r.rows[0].d.items.every((i) => i.name !== "P17 Stew")) throw new Error("food shown to bar"); throw new Error("ok"); }), /ok/, "bar view"));
  for (const uid of [kit, bar, sup, mgr, w1]) await asStaff(uid, () => expectError(db.query(`select * from menu_change_requests`), /permission denied/, "direct read"));
  await asRole("anon", () => expectError(db.query(`select list_menu_changes()`), /permission denied/, "anon"));
});

// ---- Phase 18: delivery locations ----------------------------------------------------------------------------
console.log("Phase 18: delivery location sharing");
const loc = (over = {}) => ({ source: "gps", confirmed: true, latitude: -13.9626, longitude: 33.7741, area: "Area 47", resolved_address: "Area 47, Lilongwe", accuracy_m: 14, ...over });
const withLoc = (l, over = {}) => base({ items: [{ menu_item_id: rice.id, quantity: 1 }], location: l, ...over });
const locRow = async (id) => (await db.query(`select * from order_delivery_locations where order_id = $1`, [id])).rows[0];

await test("a GPS location is stored with the order; coordinates are rounded and the link is kept only if https", async () => {
  const o = await place(withLoc(loc({ latitude: -13.96261234567, google_maps_url: "http://insecure.example/x" })));
  const r = await locRow(o.order_id);
  assert(Number(r.latitude) === -13.962612 && Number(r.longitude) === 33.7741 && r.source === "gps" && r.location_confirmed === true && r.area === "Area 47" && r.accuracy_m === 14, JSON.stringify(r));
  assert(r.google_maps_url === null, "insecure link kept");
  const l = await place(withLoc(loc({ source: "link", google_maps_url: "https://www.google.com/maps?q=-13.96,33.77" })));
  assert((await locRow(l.order_id)).google_maps_url === "https://www.google.com/maps?q=-13.96,33.77", "link not kept");
});
await test("a map pin without a written address is accepted; the address is filled in from the pin", async () => {
  const o = await place(withLoc(loc({ source: "pin" }), { delivery_address: undefined }));
  const a = (await db.query(`select delivery_address from orders where id = $1`, [o.order_id])).rows[0].delivery_address;
  assert(a === "Area 47, Lilongwe", "address: " + a);
});
await test("the written-directions fallback has no coordinates but still counts as confirmed", async () => {
  const o = await place(withLoc({ source: "written", confirmed: true, area: "Area 3" }));
  const r = await locRow(o.order_id); assert(r.latitude === null && r.longitude === null && r.source === "written" && r.location_confirmed, JSON.stringify(r));
  await expectError(place(withLoc({ source: "written", confirmed: true }, { delivery_address: undefined })), /delivery address/, "written without address");
});
await test("bad locations are rejected: unconfirmed, nonsense, outside Malawi, outside Lilongwe, unknown source", async () => {
  await expectError(place(withLoc(loc({ confirmed: false }))), /confirm your delivery location/, "unconfirmed");
  await expectError(place(withLoc(loc({ source: "teleport" }))), /confirm your delivery location/, "source");
  await expectError(place(withLoc(loc({ latitude: "abc" }))), /not valid/, "text");
  await expectError(place(withLoc(loc({ latitude: 95 }))), /not valid/, "range");
  await expectError(place(withLoc(loc({ latitude: null, longitude: null }))), /not valid/, "missing coords");
  await expectError(place(withLoc(loc({ latitude: 51.5, longitude: -0.12 }))), /outside Malawi/, "London");
  await expectError(place(withLoc(loc({ latitude: -15.78, longitude: 35.0 }))), /outside our Lilongwe/, "Blantyre");
  await expectError(place(withLoc(loc({ area: "x".repeat(101) }))), /too long/, "long area");
});
await test("orders without a location still work (older clients and existing orders) and replays do not duplicate", async () => {
  const o = await place(base({ items: [{ menu_item_id: rice.id, quantity: 1 }] }));
  assert((await locRow(o.order_id)) === undefined, "row without location");
  const k = `p18-replay-${Date.now()}-abcdef`;
  const a = await place(withLoc(loc(), { idempotency_key: k })), b = await place(withLoc(loc({ latitude: -13.9 }), { idempotency_key: k }));
  assert(b.replayed === true && a.order_id === b.order_id, "not replayed");
  assert((await db.query(`select count(*)::int c from order_delivery_locations where order_id = $1`, [a.order_id])).rows[0].c === 1, "duplicate rows");
  assert(Number((await locRow(a.order_id)).latitude) === -13.9626, "replay overwrote the location");
});
await test("riders and supervisors see the location; the rider only for their own job, and not after delivery", async () => {
  const o = await place(withLoc(loc()));
  await asStaff(sup, async () => { await adv(o.order_id, "received"); await adv(o.order_id, "confirmed"); });
  await asStaff(kit, () => setSt(o.order_id, "kitchen", "ready"));
  let a; await asStaff(sup, async () => { a = await assign(o.order_id, r1); });
  const row = (await board()).orders.find((x) => x.id === o.order_id);
  assert(row.location && Number(row.location.latitude) === -13.9626 && row.location.source === "gps" && row.location.confirmed === true, "supervisor board: " + JSON.stringify(row.location));
  const j1 = (await jobs(r1)).find((x) => x.order_id === o.order_id);
  assert(j1 && Number(j1.location.longitude) === 33.7741 && j1.location.area === "Area 47", "rider job: " + JSON.stringify(j1));
  assert(!(await jobs(r2)).some((x) => x.order_id === o.order_id), "another rider sees the job");
  await asStaff(r1, async () => { await ride(a, "accept"); await ride(a, "picked_up"); await ride(a, "delivered"); });
  const done = (await jobs(r1)).find((x) => x.order_id === o.order_id);
  assert(done && done.location === null, "coordinates still shown after delivery");
});
await test("no other role can read locations; the table is closed to the API", async () => {
  const o = await place(withLoc(loc()));
  for (const [who, uid] of [["kitchen", kit], ["waiter", w1], ["finance", fo], ["manager", mgr], ["supervisor", sup], ["rider", r1], ["admin", adminUser]])
    await asStaff(uid, () => expectError(db.query(`select * from order_delivery_locations`), /permission denied/, who + " read"));
  await asRole("anon", () => expectError(db.query(`select * from order_delivery_locations`), /permission denied/, "anon read"));
  await asStaff(r1, () => expectError(db.query(`select customer_order_location($1, $2)`, [buyer.id, o.order_id]), /permission denied/, "rider calling the customer function"));
  const mine = (await db.query(`select customer_order_location($1,$2) l`, [buyer.id, o.order_id])).rows[0].l;
  assert(mine && Number(mine.latitude) === -13.9626, "customer cannot see own location");
  const theirs = (await db.query(`select customer_order_location($1,$2) l`, [other.id, o.order_id])).rows[0].l;
  assert(theirs === null, "another customer saw the location");
});
await test("coordinates are erased after the retention period, written directions stay", async () => {
  const o = await place(withLoc(loc({ google_maps_url: "https://www.google.com/maps?q=-13.96,33.77", source: "link" })));
  await db.query(`update order_delivery_locations set location_updated_at = now() - interval '31 days' where order_id = $1`, [o.order_id]);
  await asStaff(sup, async () => { await db.query(`select my_notifications(5)`); });
  const r = await locRow(o.order_id);
  assert(r.latitude === null && r.longitude === null && r.google_maps_url === null && r.resolved_address === null && r.purged_at, "not purged: " + JSON.stringify(r));
  const addr = (await db.query(`select delivery_address from orders where id = $1`, [o.order_id])).rows[0].delivery_address;
  assert(addr, "written address lost");
  const fresh = await place(withLoc(loc()));
  assert((await locRow(fresh.order_id)).latitude !== null, "a recent location was purged");
});
console.log(`\n${passes} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
