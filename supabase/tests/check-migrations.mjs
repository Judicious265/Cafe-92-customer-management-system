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
  create table auth.users (id uuid primary key default gen_random_uuid());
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
async function asRole(role, fn, sub) {
  await db.exec(`set role ${role}`);
  if (sub) await db.exec(`select set_config('request.jwt.claim.sub', '${sub}', false)`);
  try { return await fn(); }
  finally { await db.exec(`reset role`); await db.exec(`select set_config('request.jwt.claim.sub', '', false)`); }
}

// --- 1. migrations apply, in order ----------------------------------------------------
console.log("Migrations");
const files = readdirSync(migrationsDir).filter((f) => f.endsWith(".sql")).sort();
for (const f of files) {
  await test(`apply ${f}`, async () => { await db.exec(readFileSync(join(migrationsDir, f), "utf8")); });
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
    const n = await asRole("anon", async () => (await db.query(`select count(*)::int as n from ${t}`)).rows[0].n);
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
    const r = await db.query(`update orders set total = 0`);
    assert(r.affectedRows === 0, "anon updated rows");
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
    assert((await db.query(`select count(*)::int as n from menu_items`)).rows[0].n === 0, "anon can read the base menu_items table");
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
    assert((await db.query(`select count(*)::int as n from customer_feedback`)).rows[0].n === 0, "anon reads raw feedback");
  });
});

await db.exec(`insert into restaurant_settings (key, value) values ('internal_secret', '"x"'), ('social_links', '{}') on conflict (key) do nothing`);
await test("anon reads only whitelisted settings keys", async () => {
  await asRole("anon", async () => {
    const keys = (await db.query(`select key from restaurant_settings`)).rows.map((r) => r.key);
    assert(!keys.includes("internal_secret"), "non-public key visible");
    assert(keys.includes("theme") && keys.includes("alcohol_notice"), `public keys missing: ${keys}`);
  });
});

await test("RLS is enabled on every table in public", async () => {
  const { rows } = await db.query(
    `select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity order by 1`);
  assert(rows.length === 0, `RLS missing on: ${rows.map((r) => r.relname).join(", ")}`);
});

await test("staff permission model: waiter can read orders, cannot touch finance", async () => {
  const { rows: [role] } = await db.query(`select id from roles where code = 'waiter'`);
  const { rows: [u] } = await db.query(`insert into auth.users default values returning id`);
  await db.query(`insert into employees (id, full_name, role_id) values ($1, 'W', $2)`, [u.id, role.id]);
  await asRole("authenticated", async () => {
    assert((await db.query(`select count(*)::int as n from orders`)).rows[0].n > 0, "waiter cannot read orders");
    assert((await db.query(`select count(*)::int as n from payments`)).rows[0].n === 0, "waiter can read payments");
  }, u.id);
});

console.log(`\n${passes} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
