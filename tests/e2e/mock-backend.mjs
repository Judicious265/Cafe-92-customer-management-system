// Test-only stand-in for Supabase's REST API (PostgREST) + the SMS gateway. Stateful, in memory.
import http from "node:http";
import { randomUUID, createHash } from "node:crypto";

const T = { customers: [], customer_sessions: [], phone_otps: [], orders: [],
  menu_categories: [], menu_items_public: [], menu_item_customisations: [], delivery_zones_public: [], tables: [], table_sessions: [], employees: [], order_status_history: [], delivery_assignments: [], payments: [], payment_transactions: [], expenses: [], restaurant_settings: [], notifications: [], menu_items: [], delivery_zones: [], delivery_fees: [], promotional_banners: [], customer_feedback: [], audit_logs: [], roles: [], permissions: [], role_permissions: [], menu_change_requests: [] };

// Seed data for the ordering flows. Real validation lives in SQL (place_order) and is tested by `npm run db:check`;
// this stand-in only mirrors enough of it to exercise the web app end to end.
const id = () => randomUUID();
const catFood = { id: id(), name: "Mains", station: "kitchen", is_alcoholic: false, sort_order: 1, is_active: true };
const catBeer = { id: id(), name: "Beers", station: "bar", is_alcoholic: true, sort_order: 2, is_active: true };
T.menu_categories.push(catFood, catBeer);
const mk = (category_id, name, price, extra = {}) => ({ id: id(), category_id, name, description: null, price, image_url: null, is_available: true, is_special: false, ...extra });
const rice = mk(catFood.id, "Chicken and Rice", 5000);
const chips = mk(catFood.id, "Plain Chips", 2000);
const gone = mk(catFood.id, "Sold Out Stew", 4000, { is_available: false });
const lager = mk(catBeer.id, "Carlsberg", 2500);
T.menu_items_public.push(rice, chips, gone, lager);
const opt = (menu_item_id, group_name, option_name, price_delta, allow_multiple = false) => ({ id: id(), menu_item_id, group_name, option_name, price_delta, allow_multiple });
const large = opt(rice.id, "Size", "Large", 1000);
const medium = opt(rice.id, "Size", "Medium", 500);
const egg = opt(rice.id, "Extras", "Egg", 300, true);
T.menu_item_customisations.push(large, medium, egg);
const zone = { id: id(), name: "Area 47", fee: 2000 };
T.delivery_zones_public.push(zone);
T.tables.push({ id: id(), label: "T7", seats: 4, qr_token: "tabletoken7", is_active: true, assigned_waiter_id: null });

// --- Staff stand-in: Supabase Auth (password login) and the staff RPCs ---------------------
const USERS = [
  { id: id(), email: "waiter@cafe92.test", password: "Waiter-Pass-2026", name: "Wanda Waiter", role: "waiter" },
  { id: id(), email: "manager@cafe92.test", password: "Manager-Pass-2026", name: "Mike Manager", role: "manager" },
  { id: id(), email: "finance@cafe92.test", password: "Finance-Pass-2026", name: "Fiona Finance", role: "finance" },
  { id: id(), email: "cook@cafe92.test", password: "Cook-Pass-2026", name: "Chef Chikondi", role: "kitchen" },
  { id: id(), email: "barman@cafe92.test", password: "Barman-Pass-2026", name: "Baraka Barman", role: "bartender" },
  { id: id(), email: "super@cafe92.test", password: "Super-Pass-2026", name: "Sam Supervisor", role: "supervisor" },
  { id: id(), email: "rider@cafe92.test", password: "Rider-Pass-2026", name: "Rita Rider", role: "delivery", phone: "+265991777001" },
  { id: id(), email: "admin@cafe92.test", password: "Admin-Pass-2026", name: "Ada Admin", role: "admin" },
  { id: id(), email: "rider2@cafe92.test", password: "Rider2-Pass-2026", name: "Remy Rider", role: "delivery", phone: "+265991777002" },
];
for (const u of USERS) T.employees.push({ id: u.id, full_name: u.name, role: u.role, phone: u.phone ?? null, is_active: true });
T.menu_items.push(rice, chips, gone, lager);
const CONFIG = new Set(["menu_categories", "menu_items", "menu_item_customisations", "tables", "delivery_zones", "delivery_fees", "restaurant_settings", "promotional_banners"]);
let auditSeq = 0;
const audit = (actor, action, entity, before, after) => T.audit_logs.push({ id: ++auditSeq, at: new Date().toISOString(), actor: actor?.name ?? "System", action, entity, entity_id: null, before, after });
const THRESH = { pending: 5, received: 5, confirmed: 5, preparing: 25, ready: 10, out_for_delivery: 45 };
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const tokenFor = (u) => `${b64({ alg: "HS256", typ: "JWT" })}.${b64({ sub: u.id, role: "authenticated", aud: "authenticated", email: u.email, exp: Math.floor(Date.now() / 1000) + 3600 })}.mocksig`;
const userFromAuth = (req) => {
  const t = (req.headers.authorization ?? "").replace(/^Bearer /, "");
  try { const sub = JSON.parse(Buffer.from(t.split(".")[1], "base64url").toString()).sub; return USERS.find((u) => u.id === sub) ?? null; } catch { return null; }
};
const authUser = (u) => ({ id: u.id, aud: "authenticated", role: "authenticated", email: u.email, app_metadata: {}, user_metadata: {}, created_at: new Date().toISOString() });
const ALLOWED = {
  waiter: ["pending>received", "received>confirmed", "ready>served", "pending>cancelled", "received>cancelled"],
  supervisor: ["pending>received", "received>confirmed", "pending>cancelled", "received>cancelled", "delivered>completed", "ready>served"],
  manager: ["pending>received", "received>confirmed", "confirmed>preparing", "preparing>ready", "ready>served", "pending>cancelled", "received>cancelled", "confirmed>cancelled", "preparing>cancelled"],
};
const LIVE = ["assigned", "accepted", "picked_up"];
const ACTIVE = ["pending", "received", "confirmed", "preparing", "ready"];
let orderSeq = 1000; // keeps clear of order numbers seeded by other tests
const limits = new Map();
const sms = [];

const json = (res, status, body, headers = {}) => {
  res.writeHead(status, { "content-type": "application/json", ...headers });
  res.end(body === undefined ? "" : JSON.stringify(body));
};
const readBody = (req) => new Promise((r) => { const parts = []; req.on("data", (c) => parts.push(c)); req.on("end", () => { req.raw = Buffer.concat(parts); r(req.raw.toString("utf8")); }); });
const uploads = [];

function applyFilters(rows, params) {
  const reserved = new Set(["select", "order", "limit", "offset", "columns"]);
  let out = rows;
  for (const [key, val] of params) {
    if (reserved.has(key)) continue;
    const dot = val.indexOf(".");
    const op = val.slice(0, dot), arg = val.slice(dot + 1);
    out = out.filter((row) => {
      const v = row[key];
      switch (op) {
        case "eq": return String(v) === arg;
        case "neq": return String(v) !== arg;
        case "is": return arg === "null" ? v === null || v === undefined : v !== null && v !== undefined;
        case "gt": return v !== null && v !== undefined && String(v) > arg;
        case "lt": return v !== null && v !== undefined && String(v) < arg;
        case "gte": return String(v) >= arg;
        case "lte": return String(v) <= arg;
        case "in": return arg.replace(/^\(|\)$/g, "").split(",").includes(String(v));
        default: throw new Error(`mock: unsupported operator ${op} on ${key}`);
      }
    });
  }
  const order = params.get("order");
  if (order) {
    const [col, dir] = order.split(".");
    out = [...out].sort((a, b) => (a[col] < b[col] ? -1 : a[col] > b[col] ? 1 : 0) * (dir === "desc" ? -1 : 1));
  }
  const limit = params.get("limit");
  if (limit) out = out.slice(0, Number(limit));
  return out;
}

const server = http.createServer(async (req, res) => {
  res.setHeader("access-control-allow-origin", "*");
  res.setHeader("access-control-allow-headers", "*");
  res.setHeader("access-control-allow-methods", "GET,POST,PATCH,PUT,DELETE,OPTIONS");
  if (req.method === "OPTIONS") { res.statusCode = 204; return res.end(); }
  const url = new URL(req.url, "http://x");
  const path = url.pathname;
  const bodyText = req.method === "GET" ? "" : await readBody(req);

  // --- SMS gateway stand-in -------------------------------------------------------
  if (path === "/sms" && req.method === "POST") {
    const f = new URLSearchParams(bodyText);
    sms.push({ to: f.get("to"), message: f.get("message"), apiKey: req.headers.apikey, username: f.get("username") });
    return json(res, 201, { SMSMessageData: { Recipients: [{ statusCode: 101, number: f.get("to") }] } });
  }
  if (path === "/__sms") return json(res, 200, sms);
  if (path === "/__sms/clear") { sms.length = 0; return json(res, 200, {}); }

  // --- Storage stand-in: records what the app uploads ---------------------------
  if (path.startsWith("/storage/v1/object/") && req.method === "POST") {
    const rel = decodeURIComponent(path.replace("/storage/v1/object/", ""));
    uploads.push({ path: rel, contentType: req.headers["content-type"], bytes: req.raw.length, b64: req.raw.toString("base64") });
    return json(res, 200, { Key: rel, Id: id() });
  }
  if (path === "/__uploads") return json(res, 200, uploads);

  // --- test helpers ---------------------------------------------------------------
  if (path === "/__limits/clear") { limits.clear(); return json(res, 200, {}); }
  if (path === "/__state") return json(res, 200, T);
  if (path === "/__seed/clear-notifications" && req.method === "POST") { const k = url.searchParams.get("kind"); T.notifications = T.notifications.filter((n) => !n.kind.startsWith(k)); return json(res, 200, {}); }
  if (path === "/__seed/notification" && req.method === "POST") {
    const n = { id: id(), order_id: null, target_employee_id: null, target_role: null, payload: {}, created_at: new Date().toISOString(), acknowledged_at: null, ...JSON.parse(bodyText) };
    T.notifications.push(n); if (!url.searchParams.get("quiet")) pushChange("notifications", "INSERT", n);
    return json(res, 201, n);
  }
  if (path === "/__seed/payment" && req.method === "POST") { T.payments.push({ id: id(), status: "verified", ...JSON.parse(bodyText) }); return json(res, 200, {}); }
  if (path === "/__seed/order") {
    const o = JSON.parse(bodyText);
    T.orders.push({ id: randomUUID(), created_at: new Date().toISOString(), ...o });
    return json(res, 200, {});
  }

  // --- Supabase Auth stand-in -----------------------------------------------------
  if (path === "/auth/v1/token" && req.method === "POST") {
    const body = JSON.parse(bodyText || "{}");
    const grant = url.searchParams.get("grant_type");
    const u = grant === "refresh_token" ? USERS.find((x) => "r-" + x.id === body.refresh_token)
      : USERS.find((x) => x.email === body.email && x.password === body.password);
    if (!u) return json(res, 400, { code: 400, error_code: "invalid_credentials", msg: "Invalid login credentials" });
    return json(res, 200, { access_token: tokenFor(u), token_type: "bearer", expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, refresh_token: "r-" + u.id, user: authUser(u) });
  }
  if (path === "/auth/v1/user") {
    const u = userFromAuth(req);
    return u ? json(res, 200, authUser(u)) : json(res, 401, { code: 401, error_code: "bad_jwt", msg: "invalid JWT" });
  }
  if (path === "/auth/v1/logout") return json(res, 204, undefined);
  if (path === "/__order/status" && req.method === "POST") { // simulates the kitchen (Phase 8)
    const { order_number, status } = JSON.parse(bodyText);
    const o = T.orders.find((x) => x.order_number === order_number); o.status = status;
    return json(res, 200, {});
  }

  // --- Staff RPCs -----------------------------------------------------------------
  if (path === "/rest/v1/rpc/current_role_code") {
    const u = userFromAuth(req);
    return json(res, 200, u ? u.role : null);
  }
  if (path === "/rest/v1/rpc/advance_order") {
    const { p_order, p_to, p_note } = JSON.parse(bodyText);
    const u = userFromAuth(req);
    const fail = (m) => json(res, 400, { code: "P0001", message: m });
    if (!u) return fail("C92: Please sign in again.");
    const o = T.orders.find((x) => x.id === p_order);
    if (!o) return fail("C92: Order not found.");
    if (!(ALLOWED[u.role] ?? []).includes(`${o.status}>${p_to}`)) return fail(`C92: This order is now "${o.status}". You cannot change it to "${p_to}".`);
    if (p_to === "cancelled" && !(p_note ?? "").trim()) return fail("C92: Please give a reason for cancelling.");
    T.order_status_history.push({ order_id: o.id, from_status: o.status, to_status: p_to, changed_by: u.id, note: p_note });
    o.status = p_to;
    if (p_to === "cancelled") for (const pp of T.payments.filter((x) => x.order_id === o.id && ["pending", "awaiting_verification"].includes(x.status))) { pp.status = "failed"; o.payment_status = "failed"; }
    if (p_to === "served") for (const i of o.order_items ?? []) i.status = "served";
    if (u.role === "waiter" && !o.assigned_waiter_id) o.assigned_waiter_id = u.id;
    return json(res, 200, p_to);
  }
  if (path === "/rest/v1/rpc/station_tickets") {
    const u = userFromAuth(req);
    const { p_station } = JSON.parse(bodyText || "{}");
    const fail = (m) => json(res, 400, { code: "P0001", message: m });
    const station = u?.role === "kitchen" ? "kitchen" : u?.role === "bartender" ? "bar" : p_station;
    if (!u || !["kitchen", "bartender", "supervisor", "manager"].includes(u.role) || !station) return fail("C92: You cannot open this board.");
    const stateOf = (items) => items.length === 0 ? null : items.every((i) => i.status === "ready") ? "ready" : items.some((i) => ["preparing", "ready"].includes(i.status)) ? "preparing" : "pending";
    const out = T.orders.filter((o) => ["confirmed", "preparing", "ready"].includes(o.status) && o.order_items?.some((i) => i.station === station && i.status !== "cancelled"))
      .map((o) => {
        const mine = o.order_items.filter((i) => i.station === station && i.status !== "cancelled");
        const other = o.order_items.filter((i) => i.station !== station && i.status !== "cancelled");
        return { order_id: o.id, order_number: o.order_number, type: o.type, table: T.tables.find((t) => t.id === o.table_id)?.label ?? null, status: o.status,
          created_at: o.created_at, special_instructions: o.special_instructions ?? null, age_confirmed: !!o.age_confirmed,
          station_state: stateOf(mine), other_station_state: stateOf(other),
          items: mine.map((i) => ({ id: i.id, name: i.item_name, quantity: i.quantity, customisations: i.customisations ?? [], notes: i.notes ?? null, prep_notes: null, status: i.status })) };
      });
    return json(res, 200, out);
  }
  if (path === "/rest/v1/rpc/set_station_state") {
    const { p_order, p_station, p_to } = JSON.parse(bodyText);
    const u = userFromAuth(req);
    const fail = (m) => json(res, 400, { code: "P0001", message: m });
    const okRole = u && ((p_station === "kitchen" && ["kitchen", "supervisor", "manager"].includes(u.role)) || (p_station === "bar" && ["bartender", "supervisor", "manager"].includes(u.role)));
    if (!okRole) return fail("C92: You cannot update this station.");
    const o = T.orders.find((x) => x.id === p_order);
    if (!o) return fail("C92: Order not found.");
    if (!["confirmed", "preparing"].includes(o.status)) return fail(`C92: This order is now "${o.status}" and can no longer be changed here.`);
    const mine = o.order_items.filter((i) => i.station === p_station && i.status !== "cancelled");
    if (p_to === "preparing") for (const i of mine) { if (["pending", "ready"].includes(i.status)) i.status = "preparing"; }
    else for (const i of mine) { if (["pending", "preparing"].includes(i.status)) i.status = "ready"; }
    if (o.status === "confirmed") { T.order_status_history.push({ order_id: o.id, from_status: "confirmed", to_status: "preparing", changed_by: u.id }); o.status = "preparing"; }
    if (o.order_items.every((i) => ["ready", "cancelled"].includes(i.status)) && o.status === "preparing") { T.order_status_history.push({ order_id: o.id, from_status: "preparing", to_status: "ready", changed_by: u.id }); o.status = "ready"; }
    return json(res, 200, null);
  }
  if (path === "/rest/v1/rpc/set_item_availability") {
    const { p_item, p_available } = JSON.parse(bodyText);
    const u = userFromAuth(req);
    const it = T.menu_items_public.find((x) => x.id === p_item);
    const st = it && T.menu_categories.find((c) => c.id === it.category_id)?.station;
    const ok = u && (["manager", "supervisor", "admin"].includes(u.role) || (u.role === "kitchen" && st === "kitchen") || (u.role === "bartender" && st === "bar"));
    if (!ok) return json(res, 400, { code: "P0001", message: "C92: You cannot change this item." });
    it.is_available = p_available;
    return json(res, 200, null);
  }
  if (path === "/rest/v1/rpc/close_table_session") {
    const { p_session } = JSON.parse(bodyText);
    if (T.orders.some((o) => o.table_session_id === p_session && ACTIVE.includes(o.status))) return json(res, 400, { code: "P0001", message: "C92: This table still has orders in progress." });
    const sess = T.table_sessions.find((x) => x.id === p_session); if (sess) sess.closed_at = new Date().toISOString();
    return json(res, 200, null);
  }

  // --- Delivery (Phase 9) ---------------------------------------------------------
  if (["delivery_board", "assign_delivery", "rider_jobs", "rider_update"].some((n) => path === `/rest/v1/rpc/${n}`)) {
    const u = userFromAuth(req);
    const fail = (m) => json(res, 400, { code: "P0001", message: m });
    const args = JSON.parse(bodyText || "{}");
    const lastA = (oid) => T.delivery_assignments.filter((a) => a.order_id === oid).sort((a, b) => (a.assigned_at < b.assigned_at ? 1 : -1))[0] ?? null;
    const emp = (rid) => T.employees.find((e) => e.id === rid);
    const note = (o, to, text) => T.order_status_history.push({ order_id: o.id, from_status: o.status, to_status: to, changed_by: u.id, note: text });
    if (path.endsWith("delivery_board")) {
      if (!u || !["supervisor", "manager"].includes(u.role)) return fail("C92: You cannot open the delivery board.");
      const orders = T.orders.filter((o) => o.type === "delivery" && ["pending", "received", "confirmed", "preparing", "ready", "out_for_delivery"].includes(o.status)).map((o) => {
        const a = lastA(o.id); const z = T.delivery_zones_public.find((x) => x.id === o.delivery_zone_id);
        return { id: o.id, order_number: o.order_number, status: o.status, created_at: o.created_at, zone: z?.name ?? null, address: o.delivery_address, landmark: null, instructions: null, location: o.location ?? null,
          phone: o.delivery_phone, customer: o.customer_nickname, total: o.total, payment_method: o.payment_method ?? "cash", payment_status: o.payment_status ?? "pending",
          item_count: o.order_items.reduce((n, i) => n + i.quantity, 0),
          assignment: a ? { id: a.id, status: a.status, rider_id: a.rider_id, rider_name: emp(a.rider_id).full_name, rider_phone: emp(a.rider_id).phone, note: a.note ?? null, assigned_at: a.assigned_at, picked_up_at: a.picked_up_at ?? null } : null };
      });
      const riders = T.employees.filter((e) => e.role === "delivery" && e.is_active).map((e) => ({ id: e.id, name: e.full_name, phone: e.phone, active_jobs: T.delivery_assignments.filter((a) => a.rider_id === e.id && LIVE.includes(a.status)).length }));
      const delivered = T.orders.filter((o) => o.type === "delivery" && o.status === "delivered").map((o) => { const a = lastA(o.id); return { id: o.id, order_number: o.order_number, status: o.status, rider_name: a ? emp(a.rider_id).full_name : null, delivered_at: a?.delivered_at ?? null }; });
      return json(res, 200, { orders, riders, delivered });
    }
    if (path.endsWith("assign_delivery")) {
      if (!u || !["supervisor", "manager"].includes(u.role)) return fail("C92: You cannot assign deliveries.");
      const o = T.orders.find((x) => x.id === args.p_order);
      if (!o || o.type !== "delivery") return fail("C92: Delivery order not found.");
      if (!["confirmed", "preparing", "ready", "out_for_delivery"].includes(o.status)) return fail("C92: Confirm the order first. A rider can be assigned once it is confirmed.");
      const r = emp(args.p_rider);
      if (!r || r.role !== "delivery" || !r.is_active) return fail("C92: That person is not an active delivery rider.");
      const live = T.delivery_assignments.find((a) => a.order_id === o.id && LIVE.includes(a.status));
      if (live) {
        if (live.status === "picked_up") return fail("C92: The rider has already collected this order. Ask the rider to report a failed delivery first.");
        if (live.rider_id === r.id) return fail("C92: This rider already has the order.");
        live.status = "reassigned";
      }
      T.delivery_assignments.push({ id: id(), order_id: o.id, rider_id: r.id, assigned_by: u.id, status: "assigned", assigned_at: new Date().toISOString(), picked_up_at: null, delivered_at: null, note: null });
      return json(res, 200, T.delivery_assignments.at(-1).id);
    }
    if (path.endsWith("rider_jobs")) {
      if (!u || u.role !== "delivery") return fail("C92: This page is for delivery riders.");
      const out = T.delivery_assignments.filter((a) => a.rider_id === u.id && (LIVE.includes(a.status) || a.status === "delivered")).map((a) => {
        const o = T.orders.find((x) => x.id === a.order_id); const z = T.delivery_zones_public.find((x) => x.id === o.delivery_zone_id);
        return { assignment_id: a.id, assignment_status: a.status, assigned_at: a.assigned_at, accepted_at: a.accepted_at ?? null, picked_up_at: a.picked_up_at, delivered_at: a.delivered_at,
          order_id: o.id, order_number: o.order_number, order_status: o.status, customer: o.customer_nickname, phone: o.delivery_phone, zone: z?.name ?? null,
          address: o.delivery_address, landmark: null, instructions: null, location: a.status === "delivered" ? null : (o.location ?? null), total: o.total, payment_method: o.payment_method ?? "cash", payment_status: o.payment_status ?? "pending",
          items: o.order_items.map((i) => ({ name: i.item_name, quantity: i.quantity })) };
      });
      return json(res, 200, out);
    }
    // rider_update
    if (!u || u.role !== "delivery") return fail("C92: This action is for delivery riders.");
    const a = T.delivery_assignments.find((x) => x.id === args.p_assignment && x.rider_id === u.id);
    if (!a) return fail("C92: This delivery is not assigned to you.");
    const o = T.orders.find((x) => x.id === a.order_id);
    const n = (args.p_note ?? "").trim() || null;
    const step = args.p_step;
    if (step === "accept") { if (a.status !== "assigned") return fail(`C92: This delivery is already ${a.status}.`); a.status = "accepted"; a.accepted_at = new Date().toISOString(); }
    else if (step === "picked_up") {
      if (a.status !== "accepted") return fail("C92: Accept the delivery before collecting it.");
      if (o.status === "ready") { note(o, "out_for_delivery", "Collected by rider"); o.status = "out_for_delivery"; }
      else if (o.status !== "out_for_delivery") return fail("C92: This order is not ready yet. Please wait for the kitchen.");
      a.status = "picked_up"; a.picked_up_at = new Date().toISOString();
    } else if (step === "delivered") {
      if (a.status !== "picked_up" || o.status !== "out_for_delivery") return fail("C92: Collect the order before marking it delivered.");
      note(o, "delivered", n ?? "Delivered by rider"); o.status = "delivered"; for (const i of o.order_items) i.status = "served";
      a.status = "delivered"; a.delivered_at = new Date().toISOString();
    } else if (step === "failed" || step === "decline") {
      if (!LIVE.includes(a.status)) return fail(`C92: This delivery is already ${a.status}.`);
      if (step === "decline" && a.status !== "assigned") return fail("C92: You have already accepted this delivery.");
      if (!n) return fail("C92: Please give a reason.");
      a.status = step === "decline" ? "reassigned" : "failed"; a.note = n;
    } else return fail("C92: That action is not valid.");
    return json(res, 200, step);
  }

  // --- Finance (Phase 10) ---------------------------------------------------------
  const FIN = ["confirm_payment", "reject_payment", "refund_payment", "record_expense", "approve_expense", "finance_board", "finance_summary", "submit_payment_reference"];
  if (FIN.some((n) => path === `/rest/v1/rpc/${n}`)) {
    const u = userFromAuth(req);
    const fail = (m) => json(res, 400, { code: "P0001", message: m });
    const a = JSON.parse(bodyText || "{}");
    const fn = path.split("/").pop();
    const canFin = u && ["finance", "manager"].includes(u.role);
    const pay = (pid) => T.payments.find((p) => p.id === pid);
    const ordOf = (p) => T.orders.find((o) => o.id === p.order_id);
    const sync = (p) => { const o = ordOf(p); o.payment_status = p.status; o.payment_method = p.method; };
    const refOk = (r) => r && r.length >= 6 && r.length <= 40 && /^[A-Za-z0-9._ -]+$/.test(r);
    const taken = (p, ref) => T.payments.some((x) => x.id !== p.id && x.method === p.method && x.reference?.toLowerCase() === ref.toLowerCase() && ["awaiting_verification", "verified"].includes(x.status));
    const tx = (p, kind, extra = {}) => T.payment_transactions.push({ payment_id: p.id, kind, amount: p.amount, created_at: new Date().toISOString(), ...extra });
    if (fn === "submit_payment_reference") {
      const o = T.orders.find((x) => x.id === a.p_order && x.customer_id === a.p_customer);
      if (!o) return fail("C92: Order not found.");
      if (o.payment_method === "cash") return fail("C92: Cash orders are paid in person.");
      const ref = (a.p_reference ?? "").trim();
      if (!refOk(ref)) return fail("C92: Enter the transaction reference from your payment message (6 to 40 letters and numbers).");
      let p = T.payments.filter((x) => x.order_id === o.id).at(-1);
      if (["verified", "refunded"].includes(p.status)) return fail("C92: This order is already paid.");
      if (taken(p, ref)) return fail("C92: That reference has already been used. Please check it and try again.");
      if (p.status === "failed") { p = { id: id(), order_id: o.id, method: o.payment_method, amount: o.total, status: "pending", reference: null, created_at: new Date().toISOString() }; T.payments.push(p); }
      p.status = "awaiting_verification"; p.reference = ref; sync(p);
      return json(res, 200, null);
    }
    if (fn === "finance_board") {
      if (!canFin) return fail("C92: You cannot open the finance page.");
      const row = (p) => { const o = ordOf(p); return { payment_id: p.id, order_number: o.order_number, method: p.method, amount: p.amount, reference: p.reference, order_status: o.status, type: o.type, customer: o.customer_nickname ?? "", submitted_at: p.created_at, created_at: o.created_at }; };
      return json(res, 200, {
        awaiting: T.payments.filter((p) => p.status === "awaiting_verification").map(row),
        due: T.payments.filter((p) => p.status === "pending" && ["served", "delivered", "completed"].includes(ordOf(p).status)).map(row),
        refund_due: T.payments.filter((p) => p.status === "verified" && ordOf(p).status === "cancelled").map(row),
        recent: T.payment_transactions.slice().reverse().slice(0, 30).map((t) => { const p = pay(t.payment_id); return { kind: t.kind, amount: t.amount, method: p.method, order_number: ordOf(p).order_number, reference: p.reference, at: t.created_at }; }),
        expenses: T.expenses.map((e) => ({ id: e.id, description: e.description, category: e.category, amount: e.amount, incurred_on: e.incurred_on, approved: !!e.approved_by, recorded_by: T.employees.find((x) => x.id === e.recorded_by)?.full_name })),
        upcoming_count: 0 });
    }
    if (fn === "finance_summary") {
      if (!canFin) return fail("C92: You cannot open the finance summary.");
      const ver = T.payments.filter((p) => p.status === "verified");
      const sum = (l) => l.reduce((n, p) => n + p.amount, 0);
      const by = (key) => Object.fromEntries([...new Set(ver.map(key))].map((k) => [k, sum(ver.filter((p) => key(p) === k))]));
      const exp = T.expenses.reduce((n, e) => n + e.amount, 0);
      return json(res, 200, { range: a.p_range, sales_today: sum(ver), sales_week: sum(ver), sales_month: sum(ver), collected: sum(ver), payments: ver.length,
        by_method: by((p) => p.method), by_type: by((p) => ordOf(p).type), by_category: [{ category: "Mains", amount: sum(ver) }],
        delivery_charges: 0, discounts: 0, refunds: T.payment_transactions.filter((t) => t.kind === "refund").reduce((n, t) => n + t.amount, 0),
        pending_amount: sum(T.payments.filter((p) => ["pending", "awaiting_verification"].includes(p.status))), pending_count: T.payments.filter((p) => ["pending", "awaiting_verification"].includes(p.status)).length,
        expenses: exp, expenses_unapproved: T.expenses.filter((e) => !e.approved_by).length, item_sales: sum(ver), costed_item_sales: 0, item_cost: 0, gross_profit: 0, net_after_expenses: sum(ver) - exp });
    }
    if (fn === "record_expense") {
      if (!canFin) return fail("C92: You cannot record expenses.");
      if (!a.p_description || a.p_description.length < 3) return fail("C92: Describe the expense (3 to 200 characters).");
      if (!(a.p_amount > 0)) return fail("C92: Enter a valid amount.");
      T.expenses.push({ id: id(), description: a.p_description, category: a.p_category, amount: a.p_amount, recorded_by: u.id, approved_by: u.role === "manager" ? u.id : null, incurred_on: a.p_incurred_on ?? new Date().toISOString().slice(0, 10) });
      return json(res, 200, T.expenses.at(-1).id);
    }
    if (fn === "approve_expense") {
      if (u?.role !== "manager") return fail("C92: Only a manager can approve expenses.");
      const e = T.expenses.find((x) => x.id === a.p_expense); if (!e) return fail("C92: Expense not found.");
      if (e.approved_by) return fail("C92: This expense is already approved.");
      e.approved_by = u.id; return json(res, 200, null);
    }
    if (!canFin) return fail(fn === "confirm_payment" ? "C92: You cannot confirm payments." : fn === "reject_payment" ? "C92: You cannot reject payments." : "C92: Only a manager can approve refunds.");
    const p = pay(a.p_payment); if (!p) return fail("C92: Payment not found.");
    if (fn === "confirm_payment") {
      if (!["pending", "awaiting_verification"].includes(p.status)) return fail(`C92: This payment is already ${p.status}.`);
      const method = a.p_method ?? p.method;
      let ref = method === "cash" ? null : ((a.p_reference ?? "").trim() || p.reference);
      if (method !== "cash" && !refOk(ref)) return fail("C92: Enter the transaction reference from the payment message or bank statement. Electronic payments cannot be confirmed without it.");
      p.method = method; if (taken(p, ref ?? "\u0000")) return fail("C92: That reference is already linked to another payment.");
      Object.assign(p, { method, reference: ref, status: "verified", verified_by: u.id, verified_at: new Date().toISOString() }); sync(p); tx(p, "charge"); return json(res, 200, null);
    }
    if (fn === "reject_payment") {
      if (!(a.p_reason ?? "").trim()) return fail("C92: Please give a reason.");
      if (!["pending", "awaiting_verification"].includes(p.status)) return fail(`C92: This payment is already ${p.status}.`);
      p.status = "failed"; p.note = a.p_reason; sync(p); tx(p, "rejected"); return json(res, 200, null);
    }
    if (fn === "refund_payment") {
      if (u.role !== "manager") return fail("C92: Only a manager can approve refunds.");
      if (!(a.p_reason ?? "").trim()) return fail("C92: Please give a reason for the refund.");
      if (p.status !== "verified") return fail("C92: Only a confirmed payment can be refunded.");
      p.status = "refunded"; sync(p); tx(p, "refund"); return json(res, 200, null);
    }
  }

  // --- Administration (Phase 11) ----------------------------------------------------
  if (path.startsWith("/auth/v1/admin/users")) { // Supabase Auth admin API (service role only)
    const idp = path.split("/")[5];
    const body = bodyText ? JSON.parse(bodyText) : {};
    if (req.method === "POST") {
      if (USERS.some((x) => x.email === body.email)) return json(res, 422, { code: 422, error_code: "email_exists", msg: "A user with this email address has already been registered" });
      const nu = { id: id(), email: body.email, password: body.password, name: body.email, role: null };
      USERS.push(nu); return json(res, 200, authUser(nu));
    }
    const target = USERS.find((x) => x.id === idp);
    if (req.method === "PUT") { if (!target) return json(res, 404, { msg: "not found" }); if (body.password) target.password = body.password; if (body.ban_duration) target.banned = body.ban_duration !== "none"; return json(res, 200, authUser(target)); }
    if (req.method === "DELETE") { const i = USERS.findIndex((x) => x.id === idp); if (i >= 0) USERS.splice(i, 1); return json(res, 200, {}); }
  }
  if (path === "/rest/v1/rpc/analytics_report") {
    const u = userFromAuth(req); const a = JSON.parse(bodyText || "{}");
    const fail = (m) => json(res, 400, { code: "P0001", message: m });
    if (!u || !["supervisor", "manager", "finance", "admin"].includes(u.role)) return fail("C92: You cannot open reports.");
    if (!a.p_from || !a.p_to) return fail("C92: Choose a start and an end date.");
    if (a.p_to < a.p_from) return fail("C92: The end date cannot be before the start date.");
    if ((Date.parse(a.p_to) - Date.parse(a.p_from)) / 864e5 > 365) return fail("C92: Choose a period of one year or less.");
    const local = (iso) => new Date(new Date(iso).getTime() + 2 * 3600e3);
    const ld = (iso) => local(iso).toISOString().slice(0, 10);
    const inR = (iso) => iso && ld(iso) >= a.p_from && ld(iso) <= a.p_to;
    const ords = T.orders.filter((o) => inR(o.created_at));
    const live = ords.filter((o) => o.status !== "cancelled");
    const pays = T.payments.filter((p) => ["verified", "refunded"].includes(p.status) && inR(p.verified_at));
    const days = []; for (let d = a.p_from; d <= a.p_to; d = new Date(Date.parse(d) + 864e5).toISOString().slice(0, 10)) days.push(d);
    const itemsOf = (st) => { const m = {}; for (const o of live) for (const i of o.order_items ?? []) if (i.station === st && i.status !== "cancelled") { const k = i.item_name; m[k] ??= { name: k, quantity: 0, revenue: 0 }; m[k].quantity += i.quantity; m[k].revenue += (i.unit_price ?? 0) * i.quantity; } return Object.values(m).sort((x, y) => y.quantity - x.quantity || y.revenue - x.revenue).slice(0, 10); };
    const hours = Array(24).fill(0); for (const o of live) hours[local(o.created_at).getUTCHours()]++;
    const revenue = pays.reduce((n, p) => n + Number(p.amount), 0);
    const refunds = T.payment_transactions.filter((t) => t.kind === "refund" && inR(t.created_at)).reduce((n, t) => n + Number(t.amount), 0);
    const byM = {}; for (const p of pays) { byM[p.method] ??= { method: p.method, amount: 0, count: 0 }; byM[p.method].amount += Number(p.amount); byM[p.method].count++; }
    const byType = {}; for (const o of live) byType[o.type] = (byType[o.type] ?? 0) + 1;
    const wm = {}; for (const o of live.filter((x) => x.assigned_waiter_id && x.type === "dine_in")) { const e = T.employees.find((x) => x.id === o.assigned_waiter_id); wm[o.assigned_waiter_id] ??= { id: o.assigned_waiter_id, name: e?.full_name, orders: 0, served: 0, sales: 0, avg_serve_minutes: null }; const w = wm[o.assigned_waiter_id]; w.orders++; w.sales += Number(o.total); if (["served", "completed"].includes(o.status)) w.served++; }
    const open = ["pending", "received", "confirmed", "preparing", "ready", "out_for_delivery"];
    const custs = new Set(live.map((o) => o.customer_id));
    return json(res, 200, { from: a.p_from, to: a.p_to,
      totals: { received: live.length, completed: live.filter((o) => ["served", "delivered", "completed"].includes(o.status)).length, cancelled: ords.length - live.length,
        in_progress: live.filter((o) => open.includes(o.status)).length, open_now: T.orders.filter((o) => open.includes(o.status)).length,
        avg_order_value: live.length ? Math.round(live.reduce((n, o) => n + Number(o.total), 0) / live.length) : 0, avg_prep_minutes: null, avg_serve_minutes: null, avg_delivery_minutes: null,
        revenue, refunds, net_revenue: revenue - refunds, payments: pays.length, unpaid_served: 0 },
      by_type: byType,
      daily: days.map((d) => ({ day: d, orders: live.filter((o) => ld(o.created_at) === d).length, revenue: pays.filter((p) => ld(p.verified_at) === d).reduce((n, p) => n + Number(p.amount), 0), new_customers: 0 })),
      hours, meals: itemsOf("kitchen"), drinks: itemsOf("bar"), categories: [],
      customers: { new_customers: 0, ordering_customers: custs.size, returning_customers: 0, repeat_in_period: 0 },
      waiters: Object.values(wm), riders: [],
      payments: { by_method: Object.values(byM), failed: 0, waiting_amount: 0, waiting_count: 0 }, feedback: { count: 0, average: null, complaints: 0 } });
  }
  if (path === "/rest/v1/rpc/my_notifications" || path === "/rest/v1/rpc/ack_notifications") {
    const u = userFromAuth(req); const a = JSON.parse(bodyText || "{}");
    const emp = u && T.employees.find((e) => e.id === u.id && e.is_active);
    if (!emp) return json(res, 400, { code: "P0001", message: "C92: Staff sign-in required." });
    const mineN = (n) => n.target_employee_id === u.id || (!n.target_employee_id && n.target_role === emp.role);
    if (path.endsWith("ack_notifications")) {
      let c = 0; for (const n of T.notifications) if (!n.acknowledged_at && mineN(n) && (!a.p_ids || a.p_ids.includes(n.id))) { n.acknowledged_at = new Date().toISOString(); c++; }
      return json(res, 200, c);
    }
    const list = T.notifications.filter(mineN).sort((x, y) => y.created_at.localeCompare(x.created_at)).slice(0, a.p_limit ?? 30);
    return json(res, 200, { unread: T.notifications.filter((n) => mineN(n) && !n.acknowledged_at).length,
      items: list.map((n) => ({ id: n.id, kind: n.kind, order_id: n.order_id, order_number: n.payload.order_number ?? null, payload: n.payload, created_at: n.created_at, acknowledged_at: n.acknowledged_at })) });
  }
  // --- Menu change approval (migration 017) ---------------------------------------------------------
  const MENU_FN = ["propose_menu_change", "decide_menu_change", "withdraw_menu_change", "list_menu_changes", "menu_editor_data"];
  if (MENU_FN.some((n) => path === `/rest/v1/rpc/${n}`)) {
    const u = userFromAuth(req); const a = JSON.parse(bodyText || "{}"); const fn = path.split("/").pop();
    const bad = (m) => json(res, 400, { code: "P0001", message: m });
    if (!u) return bad("C92: Staff sign-in required.");
    const approver = ["manager", "supervisor", "admin"].includes(u.role);
    const station = u.role === "kitchen" ? "kitchen" : u.role === "bartender" ? "bar" : null;
    const catOf = (cid) => T.menu_categories.find((c) => c.id === cid);
    const notify = (n) => { const row = { id: id(), order_id: null, target_employee_id: null, target_role: null, created_at: new Date().toISOString(), acknowledged_at: null, ...n }; T.notifications.push(row); pushChange("notifications", "INSERT", row); };
    if (fn === "menu_editor_data") {
      if (!station) return bad("C92: You cannot open this page.");
      const categories = T.menu_categories.filter((c) => c.station === station);
      const items = T.menu_items.filter((i) => categories.some((c) => c.id === i.category_id)).map(({ cost_price, ...rest }) => rest);
      return json(res, 200, { categories, items });
    }
    if (fn === "list_menu_changes") {
      if (!approver && !station) return bad("C92: You cannot open this page.");
      const list = T.menu_change_requests.filter((q) => approver || q.requested_by === u.id).map((q) => ({
        ...q, requester: T.employees.find((e) => e.id === q.requested_by)?.full_name, decider: T.employees.find((e) => e.id === q.decided_by)?.full_name ?? null,
        current: q.target_id ? (q.kind === "item" ? T.menu_items.find((i) => i.id === q.target_id) : catOf(q.target_id)) ?? null : null }));
      return json(res, 200, list.sort((x, y) => (y.status === "pending") - (x.status === "pending") || y.created_at.localeCompare(x.created_at)));
    }
    if (fn === "propose_menu_change") {
      if (!station) return bad("C92: Your role cannot suggest menu changes.");
      const pl = a.p_payload ?? {};
      if (String(pl.name ?? "").trim().length < 2) return bad("C92: Enter the item name (2 to 100 characters).");
      if (a.p_kind === "item") {
        if (catOf(pl.category_id)?.station !== station) return bad("C92: Choose one of your own station's categories.");
        if (!(Number(pl.price) >= 0)) return bad("C92: Enter a valid price in MWK.");
      }
      if (a.p_target) for (const q of T.menu_change_requests) if (q.requested_by === u.id && q.status === "pending" && q.target_id === a.p_target) q.status = "withdrawn";
      const q = { id: id(), requested_by: u.id, station, kind: a.p_kind, target_id: a.p_target ?? null, payload: { ...pl, name: String(pl.name).trim(), ...(a.p_kind === "category" ? { is_alcoholic: u.role === "bartender" && !!pl.is_alcoholic } : {}) }, status: "pending", decided_by: null, decided_at: null, decision_note: null, created_at: new Date().toISOString() };
      T.menu_change_requests.push(q);
      const by = T.employees.find((e) => e.id === u.id)?.full_name;
      for (const r of ["manager", "supervisor", "admin"]) notify({ kind: "menu_change_pending", target_role: r, payload: { title: `${q.target_id ? "Change to" : "New"} ${q.kind}: ${q.payload.name}`, by, station, request_id: q.id } });
      return json(res, 200, q.id);
    }
    if (fn === "withdraw_menu_change") {
      const q = T.menu_change_requests.find((x) => x.id === a.p_id && x.requested_by === u.id);
      if (!q) return bad("C92: Request not found.");
      if (q.status === "pending") q.status = "withdrawn"; else if (q.status !== "withdrawn") return bad(`C92: This request was already ${q.status}.`);
      return json(res, 200, "withdrawn");
    }
    if (fn === "decide_menu_change") {
      if (!approver) return bad("C92: Only a manager, supervisor or administrator can decide this.");
      const q = T.menu_change_requests.find((x) => x.id === a.p_id);
      if (!q) return bad("C92: Request not found.");
      const to = a.p_approve ? "approved" : "rejected";
      if (q.status === to) return json(res, 200, to);
      if (q.status !== "pending") return bad(`C92: This request was already ${q.status}.`);
      if (!a.p_approve && String(a.p_note ?? "").trim().length < 3) return bad("C92: Please give a short reason for rejecting.");
      if (a.p_approve) {
        if (q.kind === "item") {
          const row = { category_id: q.payload.category_id, name: q.payload.name, price: Number(q.payload.price), description: q.payload.description || null, image_url: q.payload.image_url || null, prep_notes: q.payload.prep_notes || null, is_available: !!q.payload.is_available, is_special: !!q.payload.is_special };
          const ex = q.target_id && T.menu_items.find((i) => i.id === q.target_id);
          if (ex) { Object.assign(ex, row); Object.assign(T.menu_items_public.find((i) => i.id === ex.id) ?? {}, row); }
          else { const n = { id: id(), created_at: new Date().toISOString(), cost_price: null, ...row }; T.menu_items.push(n); T.menu_items_public.push({ ...n }); }
        } else {
          const row = { name: q.payload.name, sort_order: Number(q.payload.sort_order ?? 0), is_active: !!q.payload.is_active, is_alcoholic: !!q.payload.is_alcoholic };
          const ex = q.target_id && catOf(q.target_id);
          if (ex) Object.assign(ex, row); else T.menu_categories.push({ id: id(), station: q.station, ...row });
        }
      }
      Object.assign(q, { status: to, decided_by: u.id, decided_at: new Date().toISOString(), decision_note: a.p_note ?? null });
      notify({ kind: "menu_change_decided", target_employee_id: q.requested_by, payload: { title: `${q.target_id ? "Change to" : "New"} ${q.kind}: ${q.payload.name}`, approved: !!a.p_approve, note: a.p_note ?? null } });
      return json(res, 200, to);
    }
  }
  const ADM = ["admin_list_employees", "admin_set_employee", "admin_create_employee", "admin_list_customers", "admin_unlock_customer", "admin_audit", "handle_feedback", "reassign_order", "ops_overview", "submit_feedback"];
  if (ADM.some((n) => path === `/rest/v1/rpc/${n}`)) {
    const u = userFromAuth(req);
    const fail = (m) => json(res, 400, { code: "P0001", message: m });
    const a = JSON.parse(bodyText || "{}");
    const fn = path.split("/").pop();
    const isAdmin = u?.role === "admin"; const isMgr = u && ["supervisor", "manager"].includes(u.role);
    if (fn === "submit_feedback") {
      const o = T.orders.find((x) => x.id === a.p_order && x.customer_id === a.p_customer);
      if (!o) return fail("C92: Order not found.");
      if (!["served", "delivered", "completed"].includes(o.status)) return fail("C92: You can rate an order once it has been served.");
      if (T.customer_feedback.some((f) => f.order_id === o.id)) return fail("C92: You have already rated this order.");
      T.customer_feedback.push({ id: id(), order_id: o.id, customer_id: o.customer_id, rating: a.p_rating, comment: a.p_comment, is_complaint: a.p_rating <= 2, created_at: new Date().toISOString(), handled_at: null, handling_note: null });
      return json(res, 200, null);
    }
    if (fn === "admin_create_employee") {
      T.employees.push({ id: a.p_id, full_name: a.p_name, role: a.p_role_code, phone: a.p_phone ?? null, is_active: true });
      const nu = USERS.find((x) => x.id === a.p_id); if (nu) { nu.name = a.p_name; nu.role = a.p_role_code; }
      audit({ name: "Admin" }, "staff.create", "employees", null, { name: a.p_name, role: a.p_role_code });
      return json(res, 200, null);
    }
    if (["admin_list_employees", "admin_set_employee", "admin_list_customers", "admin_unlock_customer", "admin_audit"].includes(fn) && !isAdmin) return fail("C92: Only an administrator can do this.");
    if (fn === "admin_list_employees") return json(res, 200, T.employees.map((e) => ({ ...e, role: e.role, active: e.is_active, email: USERS.find((x) => x.id === e.id)?.email ?? null, last_sign_in_at: null })));
    if (fn === "admin_set_employee") {
      const e = T.employees.find((x) => x.id === a.p_id);
      if (!e) return fail("C92: Employee not found.");
      if (e.id === u.id && (a.p_role_code !== e.role || a.p_active === false)) return fail("C92: You cannot change your own role or deactivate yourself.");
      if (!a.p_name || a.p_name.length < 2) return fail("C92: Enter the full name (2 to 80 characters).");
      const before = { name: e.full_name, role: e.role, active: e.is_active };
      Object.assign(e, { full_name: a.p_name, role: a.p_role_code, is_active: a.p_active, phone: a.p_phone });
      const usr = USERS.find((x) => x.id === e.id); if (usr) usr.role = e.role;
      audit(u, "staff.update", "employees", before, { name: e.full_name, role: e.role, active: e.is_active });
      return json(res, 200, null);
    }
    if (fn === "admin_list_customers") {
      const q = (a.p_q ?? "").toLowerCase();
      return json(res, 200, T.customers.filter((c) => !q || c.nickname_lower.includes(q) || c.customer_code.toLowerCase().includes(q)).map((c) => ({
        id: c.id, code: c.customer_code, nickname: c.nickname, phone: c.phone.slice(0, 5) + "•••••" + c.phone.slice(-3), phone_verified: c.phone_verified,
        created_at: c.created_at, locked: !!c.locked_until && c.locked_until > new Date().toISOString(), failed_attempts: c.failed_attempts ?? 0,
        orders: T.orders.filter((o) => o.customer_id === c.id).length })));
    }
    if (fn === "admin_unlock_customer") { const c = T.customers.find((x) => x.id === a.p_id); c.locked_until = null; c.failed_attempts = 0; audit(u, "customer.unlock", "customers", null, { nickname: c.nickname }); return json(res, 200, null); }
    if (fn === "admin_audit") {
      let l = [...T.audit_logs].sort((x, y) => y.id - x.id);
      if (a.p_prefix) l = l.filter((x) => x.action.startsWith(a.p_prefix));
      if (a.p_before) l = l.filter((x) => x.id < a.p_before);
      return json(res, 200, l.slice(0, a.p_limit ?? 50));
    }
    if (!isMgr && !(fn === "ops_overview" && isAdmin)) return fail("C92: You cannot do this.");
    if (fn === "reassign_order") {
      const o = T.orders.find((x) => x.id === a.p_order); const w = T.employees.find((x) => x.id === a.p_waiter && x.role === "waiter" && x.is_active);
      if (!o || o.type !== "dine_in") return fail("C92: Only dine-in orders can be reassigned.");
      if (!w) return fail("C92: Choose an active waiter.");
      const before = o.assigned_waiter_id; o.assigned_waiter_id = w.id;
      audit(u, "order.reassign", "orders", { waiter: before }, { waiter: w.id, order: o.order_number });
      return json(res, 200, null);
    }
    if (fn === "handle_feedback") { const f = T.customer_feedback.find((x) => x.id === a.p_id); f.handled_at = new Date().toISOString(); f.handling_note = a.p_note || null; return json(res, 200, null); }
    if (fn === "ops_overview") {
      const live = T.orders.filter((o) => THRESH[o.status] !== undefined);
      const counts = {}; for (const o of live) counts[o.status] = (counts[o.status] ?? 0) + 1;
      const delayed = live.map((o) => ({ o, mins: (Date.now() - new Date(o.status_at ?? o.created_at).getTime()) / 60000 })).filter((x) => x.mins > THRESH[x.o.status]).map(({ o, mins }) => ({
        id: o.id, order_number: o.order_number, status: o.status, type: o.type, table: T.tables.find((t) => t.id === o.table_id)?.label ?? null, minutes: Math.floor(mins), limit: THRESH[o.status],
        waiter: T.employees.find((e) => e.id === o.assigned_waiter_id)?.full_name ?? null, waiter_id: o.assigned_waiter_id }));
      const fb = T.customer_feedback;
      return json(res, 200, { counts, delayed,
        waiters: T.employees.filter((e) => e.role === "waiter" && e.is_active).map((e) => ({ id: e.id, name: e.full_name, active_orders: T.orders.filter((o) => o.assigned_waiter_id === e.id && !["completed", "cancelled"].includes(o.status)).length, served_today: 0, avg_serve_minutes: null })),
        stations: {}, deliveries: { active: 0, delivered_today: 0, avg_delivery_minutes: null, failed_today: 0, unassigned: 0 }, activity: [],
        feedback: { count: fb.length, average: fb.length ? fb.reduce((n, f) => n + f.rating, 0) / fb.length : null, complaints: fb.filter((f) => f.is_complaint).length },
        complaints: fb.filter((f) => f.is_complaint).map((f) => ({ id: f.id, rating: f.rating, comment: f.comment, created_at: f.created_at, order_number: T.orders.find((o) => o.id === f.order_id)?.order_number ?? null,
          customer: T.customers.find((c) => c.id === f.customer_id)?.nickname ?? null, handled: !!f.handled_at, handling_note: f.handling_note })), thresholds: THRESH });
    }
  }

  // --- RPC ------------------------------------------------------------------------
  if (path === "/rest/v1/rpc/hit_rate_limit") {
    const { p_key, p_limit, p_window_seconds } = JSON.parse(bodyText);
    const now = Date.now();
    let e = limits.get(p_key);
    if (!e || e.start < now - p_window_seconds * 1000) e = { start: now, hits: 0 };
    e.hits += 1;
    limits.set(p_key, e);
    return json(res, 200, e.hits <= p_limit);
  }

  if (path === "/rest/v1/rpc/customer_order_location") {
    const a = JSON.parse(bodyText || "{}"); const o = T.orders.find((x) => x.id === a.p_order && x.customer_id === a.p_customer);
    return json(res, 200, o?.location ?? null);
  }
  if (path === "/rest/v1/rpc/place_order") {
    const { p } = JSON.parse(bodyText);
    const fail = (m) => json(res, 400, { code: "P0001", message: m });
    if (T.orders.some((o) => o.idempotency_key === p.idempotency_key)) {
      const o = T.orders.find((x) => x.idempotency_key === p.idempotency_key);
      return json(res, 200, { order_id: o.id, order_number: o.order_number, total: o.total, replayed: true });
    }
    const customer = T.customers.find((c) => c.id === p.customer_id);
    if (!customer) return fail("C92: Please sign in to place an order.");
    let subtotal = 0, alcohol = false;
    const order_items = [];
    for (const l of p.items) {
      const it = T.menu_items_public.find((x) => x.id === l.menu_item_id);
      if (!it) return fail("C92: An item in your cart is no longer on the menu.");
      if (!it.is_available) return fail(`C92: "${it.name}" is currently unavailable. Please remove it from your cart.`);
      const cat = T.menu_categories.find((c) => c.id === it.category_id);
      if (cat.is_alcoholic) alcohol = true;
      const opts = l.option_ids.map((oid) => T.menu_item_customisations.find((c) => c.id === oid && c.menu_item_id === it.id));
      if (opts.some((o) => !o)) return fail("C92: An option is no longer available.");
      const unit = it.price + opts.reduce((n, o) => n + o.price_delta, 0);
      subtotal += unit * l.quantity;
      order_items.push({ id: id(), menu_item_id: it.id, station: cat.station, status: "pending", item_name: it.name, unit_price: unit, quantity: l.quantity, notes: l.notes,
        customisations: opts.map((o) => ({ group: o.group_name, option: o.option_name, price_delta: o.price_delta })) });
    }
    if (alcohol && !p.age_confirmed) return fail("C92: Please confirm you are 18 or older to order alcohol.");
    let fee = 0, table_id = null, delivery_zone_id = null, table_session_id = null;
    if (p.type === "delivery") {
      const z = T.delivery_zones_public.find((x) => x.id === p.delivery_zone_id);
      if (!z) return fail("C92: Please choose a delivery area in Lilongwe.");
      fee = z.fee; delivery_zone_id = z.id;
    } else {
      const t = T.tables.find((x) => x.qr_token === p.table_token);
      if (!t) return fail("C92: This table code is not valid. Please scan the QR code again.");
      table_id = t.id;
      let sess = T.table_sessions.find((x) => x.table_id === t.id && !x.closed_at);
      if (!sess) { sess = { id: id(), table_id: t.id, opened_at: new Date().toISOString(), closed_at: null }; T.table_sessions.push(sess); }
      table_session_id = sess.id;
    }
    let location = null, address = p.delivery_address ?? null;
    if (p.type === "delivery" && p.location) {
      const l = p.location;
      if (!l.confirmed) return fail("C92: Please confirm your delivery location.");
      if (l.source !== "written") {
        if (!(l.latitude >= -14.25 && l.latitude <= -13.75 && l.longitude >= 33.6 && l.longitude <= 34.0)) return fail("C92: That location is outside our Lilongwe delivery area. Please move the pin, or call us.");
        if (!address) address = l.resolved_address ?? "Pinned location (see map)";
      }
      location = { latitude: l.latitude ?? null, longitude: l.longitude ?? null, source: l.source, confirmed: true, area: l.area ?? null, resolved_address: l.resolved_address ?? null,
        google_maps_url: l.google_maps_url ?? null, accuracy_m: l.accuracy_m ?? null, updated_at: new Date().toISOString() };
    }
    const order = { id: id(), location, order_number: `C92-20261203-${String(++orderSeq).padStart(4, "0")}`, idempotency_key: p.idempotency_key,
      customer_id: customer.id, type: p.type, status: "pending", subtotal, delivery_fee: fee, total: subtotal + fee,
      payment_method: p.payment_method, payment_status: "pending", delivery_address: address,
      delivery_phone: p.delivery_phone ?? null, special_instructions: p.special_instructions, age_confirmed: alcohol && p.age_confirmed,
      table_id, table_session_id, delivery_zone_id, assigned_waiter_id: null, customer_nickname: customer.nickname, order_items, created_at: new Date().toISOString() };
    T.orders.push(order);
    T.payments.push({ id: id(), order_id: order.id, method: order.payment_method, amount: order.total, status: "pending", reference: null, created_at: new Date().toISOString(), verified_at: null });
    return json(res, 200, { order_id: order.id, order_number: order.order_number, total: order.total, replayed: false });
  }

  // --- PostgREST tables -----------------------------------------------------------
  const m = path.match(/^\/rest\/v1\/([a-z_]+)$/);
  if (!m) return json(res, 404, { message: "not found" });
  const table = m[1];
  const wantsObject = (req.headers.accept ?? "").includes("vnd.pgrst.object");
  const wantsRep = (req.headers.prefer ?? "").includes("return=representation");
  const rows = T[table];

  const respondRows = (list, status = 200) => {
    if (wantsObject) {
      if (list.length !== 1) return json(res, 406, { code: "PGRST116", message: "JSON object requested, multiple (or no) rows returned" });
      return json(res, status, list[0]);
    }
    return json(res, status, list);
  };

  if (!rows) {
    // Tables the public site reads (settings, menu, banners...): empty.
    return req.method === "GET" ? json(res, 200, []) : json(res, 404, { message: `mock: unknown table ${table}` });
  }

  if (req.method === "GET") {
    let list = applyFilters(rows, url.searchParams);
    if ((url.searchParams.get("select") ?? "").includes("order_items(")) {
      list = list.map((o) => ({ ...o, order_items: (o.order_items ?? []).map((i) => ({ customisations: [], notes: null, ...i })) }));
    }
    if ((url.searchParams.get("select") ?? "").includes("employees(")) {
      list = list.map((a) => { const e = T.employees.find((x) => x.id === a.rider_id); return { ...a, employees: e ? { full_name: e.full_name, phone: e.phone } : null }; });
    }
    if ((url.searchParams.get("select") ?? "").includes("tables(")) {
      list = list.map((o) => ({ ...o,
        tables: T.tables.find((t) => t.id === o.table_id) ?? null,
        delivery_zones: T.delivery_zones_public.find((z) => z.id === o.delivery_zone_id) ?? null }));
    }
    return respondRows(list);
  }

  if (CONFIG.has(table) && req.method !== "GET") {
    const wu = userFromAuth(req);
    if (wu && !(wu.role === "admin" || (wu.role === "supervisor" && ["menu_items", "menu_categories", "menu_item_customisations"].includes(table)))) return json(res, 403, { code: "42501", message: `new row violates row-level security policy for table "${table}"` });
  }
  if (req.method === "POST" && table === "restaurant_settings") {
    const b = JSON.parse(bodyText); const cur = rows.find((r) => r.key === b.key);
    audit(userFromAuth(req), "config.restaurant_settings." + (cur ? "update" : "insert"), "restaurant_settings", cur?.value ?? null, b.value);
    if (cur) cur.value = b.value; else rows.push({ ...b });
    return json(res, 201, undefined);
  }
  if (req.method === "POST") {
    const body = JSON.parse(bodyText);
    const inserted = [];
    for (const item of Array.isArray(body) ? body : [body]) {
      const row = { id: randomUUID(), created_at: new Date().toISOString(), ...item };
      if (table === "customers") {
        row.nickname_lower = row.nickname.toLowerCase();
        row.customer_code = "CU-" + randomUUID().slice(0, 8).toUpperCase();
        row.phone_verified ??= false; row.failed_attempts ??= 0; row.locked_until ??= null;
        if (rows.some((c) => c.nickname_lower === row.nickname_lower)) {
          return json(res, 409, { code: "23505", message: 'duplicate key value violates unique constraint "customers_nickname_ci"' });
        }
      }
      if (table === "customer_sessions") { row.revoked_at ??= null; }
      if (table === "phone_otps") { row.attempts ??= 0; row.consumed_at ??= null; }
      if (table === "menu_items") T.menu_items_public.push(row);
      if (CONFIG.has(table)) audit(userFromAuth(req), `config.${table}.insert`, table, null, row);
      rows.push(row);
      inserted.push(row);
    }
    return wantsRep ? respondRows(inserted, 201) : json(res, 201, undefined);
  }

  if (req.method === "PATCH") {
    const patch = JSON.parse(bodyText);
    const matched = applyFilters(rows, url.searchParams);
    for (const r of matched) {
      if (CONFIG.has(table)) audit(userFromAuth(req), `config.${table}.update`, table, { ...r }, { ...r, ...patch });
      Object.assign(r, patch);
      if (table === "customers" && patch.nickname) r.nickname_lower = patch.nickname.toLowerCase();
    }
    return wantsRep ? respondRows(matched) : json(res, 204, undefined);
  }

  return json(res, 405, { message: "mock: method not supported" });
});

// --- Realtime stand-in: just enough of the Phoenix protocol (vsn 2.0.0) for supabase-js ------------
const sockets = new Set();
const frame = (obj) => { const b = Buffer.from(JSON.stringify(obj)); const h = b.length < 126 ? Buffer.from([0x81, b.length]) : Buffer.from([0x81, 126, b.length >> 8, b.length & 255]); return Buffer.concat([h, b]); };
server.on("upgrade", (req, socket) => {
  if (!req.url.startsWith("/realtime/v1/websocket")) return socket.destroy();
  const key = req.headers["sec-websocket-key"];
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${createHash("sha1").update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64")}\r\n\r\n`);
  const sock = { socket, joins: [] }; sockets.add(sock);
  socket.on("close", () => sockets.delete(sock)); socket.on("error", () => sockets.delete(sock));
  let buf = Buffer.alloc(0);
  socket.on("data", (d) => {
    buf = Buffer.concat([buf, d]);
    for (;;) {
      if (buf.length < 2) return;
      const op = buf[0] & 15; let len = buf[1] & 127; let off = 2;
      if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
      if (buf.length < off + 4 + len) return;
      const mask = buf.subarray(off, off + 4); const payload = Buffer.from(buf.subarray(off + 4, off + 4 + len)).map((b, i) => b ^ mask[i % 4]);
      buf = buf.subarray(off + 4 + len);
      if (op === 8) return socket.end();
      if (op !== 1) continue;
      const [joinRef, ref, topic, event, body] = JSON.parse(payload.toString());
      const reply = (response = {}) => socket.write(frame([joinRef, ref, topic, "phx_reply", { status: "ok", response }]));
      if (event === "phx_join") {
        const filters = body?.config?.postgres_changes ?? [];
        sock.joins.push({ joinRef, topic, filters: filters.map((f, i) => ({ ...f, id: i + 1 })) });
        reply({ postgres_changes: filters.map((f, i) => ({ ...f, id: i + 1 })) });
      } else reply();
    }
  });
});
const pushChange = (table, type, record) => {
  for (const { socket, joins } of sockets) for (const j of joins) {
    const ids = j.filters.filter((f) => f.table === table && (f.event === "*" || f.event === type)).map((f) => f.id);
    if (ids.length) socket.write(frame([j.joinRef, null, j.topic, "postgres_changes", { ids, data: { schema: "public", table, commit_timestamp: new Date().toISOString(), type, record, columns: [], errors: null } }]));
  }
};
globalThis.__pushChange = pushChange;
server.listen(54398, () => console.log("backend mock up on 54398"));
