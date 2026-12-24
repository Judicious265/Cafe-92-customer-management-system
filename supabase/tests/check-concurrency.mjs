// Concurrency and event-delivery checks against a REAL multi-connection PostgreSQL server (embedded-postgres),
// not the single-connection PGlite used by check-migrations.mjs.   Usage: npm run db:check:concurrency
//
// What is verified for real:
//  - many simultaneous connections placing, confirming, and finishing orders (locks, uniqueness, idempotency);
//  - the exact change events the database emits on public.notifications, read from a logical-decoding slot. That is
//    the same WAL stream Supabase Realtime consumes, so "the kitchen marked Ready -> an INSERT for the right waiter"
//    is observed, not assumed;
//  - what each signed-in user can read (row-level security), including after a "reconnect".
// What is NOT verified here: Supabase's Realtime server and the browser websocket. That path is covered by the browser
// tests with a stand-in websocket, and by scripts/smoke-live.mjs against the real project.
import { readFileSync, readdirSync, mkdtempSync, rmSync, chmodSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import EmbeddedPostgres from "embedded-postgres";
import pg from "pg";

const here = dirname(fileURLToPath(import.meta.url));
const parent = mkdtempSync(join(tmpdir(), "c92-pg-")); chmodSync(parent, 0o777);   // initdb must create (and own) its own folder
const dir = join(parent, "data");
const port = 54000 + Math.floor(Math.random() * 900);
const server = new EmbeddedPostgres({ databaseDir: dir, user: "postgres", password: "pw", port, persistent: false,
  postgresFlags: ["-c", "wal_level=logical", "-c", "max_replication_slots=4", "-c", "max_connections=200"], onLog: () => {}, onError: () => {} });
let pool;
let failures = 0, passes = 0;
const test = async (name, fn) => { try { await fn(); passes++; console.log(`  PASS  ${name}`); } catch (e) { failures++; console.log(`  FAIL  ${name}\n        ${e.message}`); } };
const assert = (c, m) => { if (!c) throw new Error(m); };

async function finish(code) {
  try { await pool?.end(); } catch {}
  try { await server.stop(); } catch {}
  try { rmSync(parent, { recursive: true, force: true }); } catch {}
  process.exit(code);
}

try {
  await server.initialise(); await server.start(); await server.createDatabase("c92");
  pool = new pg.Pool({ host: "localhost", port, user: "postgres", password: "pw", database: "c92", max: 80 });
  const q = async (sql, args = []) => (await pool.query(sql, args)).rows;
  const q1 = async (sql, args = []) => (await q(sql, args))[0];

  await pool.query(`
    create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
    create schema auth;
    create table auth.users (id uuid primary key default gen_random_uuid(), email text, last_sign_in_at timestamptz);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    create schema storage;
    create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
    create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text);
    alter table storage.objects enable row level security;
    create publication supabase_realtime;
    grant usage on schema public, auth, storage to anon, authenticated, service_role;
    alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
    alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
    grant execute on function auth.uid() to anon, authenticated, service_role;`);
  console.log("Migrations");
  const mdir = join(here, "..", "migrations");
  for (const f of readdirSync(mdir).filter((f) => f.endsWith(".sql")).sort()) await pool.query(readFileSync(join(mdir, f), "utf8"));
  console.log(`  applied all migrations on a real server (port ${port})`);

  // Run as a signed-in staff member on their own connection: one "device".
  async function asStaff(uid, fn) {
    const c = await pool.connect();
    try {
      await c.query(`set role authenticated`); await c.query(`select set_config('request.jwt.claim.sub', $1, false)`, [uid]);
      return await fn((s, a = []) => c.query(s, a));
    } finally { try { await c.query(`reset role`); await c.query(`select set_config('request.jwt.claim.sub','',false)`); } finally { c.release(); } }
  }
  const settled = (ps) => Promise.allSettled(ps);

  // fixtures
  const roleId = async (c) => (await q1(`select id from roles where code = $1`, [c])).id;
  const mk = async (code, name) => { const u = await q1(`insert into auth.users default values returning id`); await q(`insert into employees (id, full_name, role_id) values ($1,$2,$3)`, [u.id, name, await roleId(code)]); return u.id; };
  const kcat = await q1(`insert into menu_categories (name, station) values ('Mains','kitchen') returning id`);
  const bcat = await q1(`insert into menu_categories (name, station, is_alcoholic) values ('Beer','bar',true) returning id`);
  const rice = await q1(`insert into menu_items (category_id, name, price) values ($1,'Rice',5000) returning id`, [kcat.id]);
  const beer = await q1(`insert into menu_items (category_id, name, price) values ($1,'Lager',2500) returning id`, [bcat.id]);
  const buyer = await q1(`insert into customers (nickname, phone, credential_hash) values ('buyer','+265991000001','x') returning id`);
  const W = [await mk("waiter", "W1"), await mk("waiter", "W2"), await mk("waiter", "W3")];
  const kit = await mk("kitchen", "Cook"), bar = await mk("bartender", "Barman"), sup = await mk("supervisor", "Sup");
  const tables = [];
  for (let i = 0; i < 3; i++) tables.push(await q1(`insert into tables (label, assigned_waiter_id) values ($1,$2) returning id, qr_token`, ["T" + i, W[i]]));
  const loose = await q1(`insert into tables (label) values ('Loose') returning id, qr_token`);
  let n = 0;
  const place = (token, items, key) => q1(`select place_order($1::jsonb) r`, [JSON.stringify({ customer_id: buyer.id, idempotency_key: key ?? `c-${++n}-${Math.random().toString(36).slice(2)}-abcdefgh`,
    type: "dine_in", payment_method: "cash", table_token: token, age_confirmed: true, items })]).then((r) => r.r);
  const food = [{ menu_item_id: rice.id, quantity: 1 }], mixedItems = [{ menu_item_id: rice.id, quantity: 1 }, { menu_item_id: beer.id, quantity: 1 }];
  const adv = (uid, id, to) => asStaff(uid, (x) => x(`select advance_order($1,$2::order_status,null)`, [id, to]));
  const confirm = async (uid, id) => { await adv(uid, id, "received"); await adv(uid, id, "confirmed"); };
  const station = (uid, id, st, to) => asStaff(uid, (x) => x(`select set_station_state($1,$2::item_station,$3::item_status)`, [id, st, to]));
  const mine = (uid) => asStaff(uid, async (x) => (await x(`select my_notifications(100) r`)).rows[0].r);

  // Change events as the database emits them (what Realtime would be sent).
  await q(`select pg_create_logical_replication_slot('c92_events','test_decoding')`);
  const drain = async () => (await q(`select data from pg_logical_slot_get_changes('c92_events', null, null)`)).map((r) => r.data);
  const notifInserts = (lines) => lines.filter((l) => l.startsWith("table public.notifications: INSERT"));

  console.log("\nSimultaneous customers");
  await test("40 customers ordering at the same moment: every order saved once, unique numbers, one new-order alert each", async () => {
    await drain();
    const res = await settled(Array.from({ length: 40 }, (_, i) => place(tables[i % 3].qr_token, i % 2 ? food : mixedItems)));
    const bad = res.filter((r) => r.status === "rejected"); assert(bad.length === 0, "failed: " + bad[0]?.reason?.message);
    const ids = res.map((r) => r.value.order_id), nums = new Set(res.map((r) => r.value.order_number));
    assert(nums.size === 40, "duplicate order numbers: " + nums.size);
    const alerts = await q1(`select count(*)::int c, count(distinct order_id)::int d from notifications where kind = 'new_order' and order_id = any($1)`, [ids]);
    assert(alerts.c === 40 && alerts.d === 40, JSON.stringify(alerts));
    const ev = notifInserts(await drain()).filter((l) => l.includes("kind[") && l.includes("new_order"));
    assert(ev.length === 40, "change events for new orders: " + ev.length);
  });
  await test("the same order sent 12 times at once (retries, double taps) creates exactly one order", async () => {
    const key = "dup-" + "x".repeat(20);
    const res = await settled(Array.from({ length: 12 }, () => place(tables[0].qr_token, food, key)));
    const c = (await q1(`select count(*)::int c from orders where idempotency_key = $1`, [key])).c;
    assert(c === 1, "orders created: " + c);
    assert(res.some((r) => r.status === "fulfilled"), "no request succeeded");
  });

  console.log("\nWaiters");
  await test("two waiters accept the same unassigned order together: exactly one wins, one history row", async () => {
    const o = await place(loose.qr_token, food);
    const res = await settled([adv(W[0], o.order_id, "received"), adv(W[1], o.order_id, "received")]);
    assert(res.filter((r) => r.status === "fulfilled").length === 1, "winners: " + res.map((r) => r.status));
    const h = (await q1(`select count(*)::int c from order_status_history where order_id = $1 and to_status = 'received'`, [o.order_id])).c;
    assert(h === 1, "history rows " + h);
  });
  await test("the same waiter on two devices pressing Confirm together: one change, no error, no duplicate alert", async () => {
    const o = await place(tables[0].qr_token, food);
    await adv(W[0], o.order_id, "received");
    const res = await settled(Array.from({ length: 6 }, () => adv(W[0], o.order_id, "confirmed")));
    assert(res.every((r) => r.status === "fulfilled"), "errors: " + res.find((r) => r.status === "rejected")?.reason?.message);
    const h = (await q1(`select count(*)::int c from order_status_history where order_id = $1 and to_status = 'confirmed'`, [o.order_id])).c;
    const k = (await q1(`select count(*)::int c from notifications where order_id = $1 and kind = 'kitchen_order'`, [o.order_id])).c;
    assert(h === 1 && k === 1, `confirmed rows ${h}, kitchen alerts ${k}`);
  });

  console.log("\nKitchen to waiter, with real change events");
  await test("kitchen marks Ready: an INSERT for exactly the right waiter is emitted, and only that waiter can read it", async () => {
    const o = await place(tables[1].qr_token, food); await confirm(W[1], o.order_id);
    await station(kit, o.order_id, "kitchen", "preparing"); await drain();
    await station(kit, o.order_id, "kitchen", "ready");
    const ev = notifInserts(await drain()).filter((l) => l.includes("ready_for_serving"));
    assert(ev.length === 1, "events: " + ev.length);
    assert(ev[0].includes(`target_employee_id[uuid]:'${W[1]}'`), "wrong recipient in event: " + ev[0]);
    const seeIt = async (uid) => (await asStaff(uid, async (x) => (await x(`select count(*)::int c from notifications where order_id = $1 and kind = 'ready_for_serving'`, [o.order_id])).rows[0].c));
    assert((await seeIt(W[1])) === 1 && (await seeIt(W[0])) === 0 && (await seeIt(W[2])) === 0 && (await seeIt(kit)) === 0, "visibility is wrong");
    assert((await q1(`select count(*)::int c from pg_publication_tables where pubname='supabase_realtime' and tablename='notifications'`)).c === 1, "notifications is not in the realtime publication");
  });
  await test("two kitchen devices press Ready together: one transition, one alert, no error", async () => {
    const o = await place(tables[2].qr_token, food); await confirm(W[2], o.order_id);
    const res = await settled(Array.from({ length: 8 }, () => station(kit, o.order_id, "kitchen", "ready")));
    assert(res.every((r) => r.status === "fulfilled"), "errors: " + res.find((r) => r.status === "rejected")?.reason?.message);
    const c = (await q1(`select count(*)::int c from notifications where order_id = $1 and kind = 'ready_for_serving'`, [o.order_id])).c;
    const h = (await q1(`select count(*)::int c from order_status_history where order_id = $1 and to_status = 'ready'`, [o.order_id])).c;
    assert(c === 1 && h === 1, `alerts ${c}, ready history ${h}`);
  });
  await test("food and drinks finished at the same instant: waiter told about the first station and about the whole order, once each", async () => {
    const o = await place(tables[0].qr_token, mixedItems); await confirm(W[0], o.order_id);
    await settled([station(kit, o.order_id, "kitchen", "ready"), station(bar, o.order_id, "bar", "ready")]);
    assert((await q1(`select status from orders where id = $1`, [o.order_id])).status === "ready", "order not ready");
    const rows = await q(`select (payload->>'partial') p from notifications where order_id = $1 and kind = 'ready_for_serving'`, [o.order_id]);
    assert(rows.length === 2 && rows.filter((r) => r.p === "true").length === 1, JSON.stringify(rows));
  });
  await test("kitchen finishes first on a mixed order: the waiter is told the food is ready before the drinks are", async () => {
    const o = await place(tables[1].qr_token, mixedItems); await confirm(W[1], o.order_id);
    await station(kit, o.order_id, "kitchen", "ready");
    const got = (await mine(W[1])).items.filter((i) => i.order_id === o.order_id && i.kind === "ready_for_serving");
    assert(got.length === 1 && got[0].payload.partial === true, "waiter not told: " + JSON.stringify(got));
  });
  await test("30 orders marked Ready at about the same time reach the right waiters; nothing lost or duplicated", async () => {
    const orders = [];
    for (let i = 0; i < 30; i++) { const o = await place(tables[i % 3].qr_token, food); orders.push({ ...o, w: W[i % 3] }); }
    await Promise.all(orders.map((o) => confirm(o.w, o.order_id)));
    await drain();
    const res = await settled(orders.map((o) => station(kit, o.order_id, "kitchen", "ready")));
    assert(res.every((r) => r.status === "fulfilled"), "errors: " + res.find((r) => r.status === "rejected")?.reason?.message);
    const ev = notifInserts(await drain()).filter((l) => l.includes("ready_for_serving"));
    assert(ev.length === 30, "change events " + ev.length);
    for (const w of W) {
      const want = orders.filter((o) => o.w === w).map((o) => o.order_id).sort();
      const got = (await mine(w)).items.filter((i) => i.kind === "ready_for_serving" && want.includes(i.order_id)).map((i) => i.order_id).sort();
      assert(JSON.stringify(got) === JSON.stringify(want), `waiter ${w}: wanted ${want.length}, got ${got.length}`);
      const foreign = (await mine(w)).items.filter((i) => i.kind === "ready_for_serving" && orders.some((o) => o.order_id === i.order_id && o.w !== w));
      assert(foreign.length === 0, "a waiter received someone else's order");
    }
  });

  console.log("\nReconnecting and several devices");
  await test("a waiter who was offline sees everything that happened on reconnect, and acknowledging on two devices is safe", async () => {
    const o = await place(tables[2].qr_token, food); await confirm(W[2], o.order_id);
    await station(kit, o.order_id, "kitchen", "ready");        // happens while W3 has no connection at all
    const first = await mine(W[2]);                             // a brand new connection = reconnect
    const mineN = first.items.find((i) => i.order_id === o.order_id && i.kind === "ready_for_serving");
    assert(mineN && !mineN.acknowledged_at && first.unread >= 1, "missed notification not delivered on reconnect");
    const res = await settled([asStaff(W[2], (x) => x(`select ack_notifications($1::uuid[])`, [[mineN.id]])), asStaff(W[2], (x) => x(`select ack_notifications($1::uuid[])`, [[mineN.id]]))]);
    assert(res.every((r) => r.status === "fulfilled"), "ack from two devices failed");
    assert((await mine(W[2])).items.find((i) => i.id === mineN.id).acknowledged_at, "not acknowledged");
    const other = (await mine(W[0])).items.find((i) => i.id === mineN.id); assert(!other, "another waiter saw it");
  });
  await test("a shared (role) alert is cleared for everyone once one person acknowledges it", async () => {
    const o = await place(loose.qr_token, food);
    const a = (await mine(W[0])).items.find((i) => i.order_id === o.order_id), b = (await mine(W[1])).items.find((i) => i.order_id === o.order_id);
    assert(a && b && a.id === b.id, "both waiters should see the shared new-order alert");
    await asStaff(W[0], (x) => x(`select ack_notifications($1::uuid[])`, [[a.id]]));
    assert((await mine(W[1])).items.find((i) => i.id === a.id).acknowledged_at, "still unread for the other waiter");
  });
  await test("an order's waiter going inactive: every waiter is told instead of nobody", async () => {
    const o = await place(tables[0].qr_token, food); await confirm(W[0], o.order_id);
    await q(`update employees set is_active = false where id = $1`, [W[0]]);
    try { await station(kit, o.order_id, "kitchen", "ready"); } finally { await q(`update employees set is_active = true where id = $1`, [W[0]]); }
    const sees = async (w) => (await mine(w)).items.some((i) => i.order_id === o.order_id && i.kind === "ready_for_serving");
    assert((await sees(W[1])) && (await sees(W[2])), "other waiters were not told");
  });

  console.log("\nOversight");
  await test("supervisors are told once about a late order even when several screens refresh together", async () => {
    const o = await place(loose.qr_token, food);
    await q(`update orders set created_at = now() - interval '40 minutes' where id = $1`, [o.order_id]);
    await q(`alter table order_status_history disable trigger user`);
    await q(`update order_status_history set changed_at = now() - interval '40 minutes' where order_id = $1`, [o.order_id]);
    await q(`alter table order_status_history enable trigger user`);
    await settled(Array.from({ length: 10 }, () => mine(sup)));
    const c = (await q1(`select count(*)::int c from notifications where order_id = $1 and kind = 'order_delayed' and target_role_id = (select id from roles where code='supervisor')`, [o.order_id])).c;
    assert(c === 1, "late alerts " + c);
    const sum = await asStaff(sup, async (x) => (await x(`select stage_summary() s`)).rows[0].s);
    assert(sum.pending.late >= 1 && sum.delayed >= 1, JSON.stringify(sum));
  });
} catch (e) {
  failures++; console.log("  FAIL  harness: " + (e.stack || e.message));
}
console.log(`\n${passes} passed, ${failures} failed`);
await finish(failures ? 1 : 0);
