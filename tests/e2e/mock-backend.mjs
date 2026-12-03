// Test-only stand-in for Supabase's REST API (PostgREST) + the SMS gateway. Stateful, in memory.
import http from "node:http";
import { randomUUID } from "node:crypto";

const T = { customers: [], customer_sessions: [], phone_otps: [], orders: [],
  menu_categories: [], menu_items_public: [], menu_item_customisations: [], delivery_zones_public: [], tables: [] };

// Seed data for the ordering flows. Real validation lives in SQL (place_order) and is tested by `npm run db:check`;
// this stand-in only mirrors enough of it to exercise the web app end to end.
const id = () => randomUUID();
const catFood = { id: id(), name: "Mains", station: "kitchen", is_alcoholic: false, sort_order: 1 };
const catBeer = { id: id(), name: "Beers", station: "bar", is_alcoholic: true, sort_order: 2 };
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
T.tables.push({ id: id(), label: "T7", qr_token: "tabletoken7", is_active: true });
let orderSeq = 1000; // keeps clear of order numbers seeded by other tests
const limits = new Map();
const sms = [];

const json = (res, status, body, headers = {}) => {
  res.writeHead(status, { "content-type": "application/json", ...headers });
  res.end(body === undefined ? "" : JSON.stringify(body));
};
const readBody = (req) => new Promise((r) => { let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => r(b)); });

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

http.createServer(async (req, res) => {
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

  // --- test helpers ---------------------------------------------------------------
  if (path === "/__limits/clear") { limits.clear(); return json(res, 200, {}); }
  if (path === "/__state") return json(res, 200, T);
  if (path === "/__seed/order") {
    const o = JSON.parse(bodyText);
    T.orders.push({ id: randomUUID(), created_at: new Date().toISOString(), ...o });
    return json(res, 200, {});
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
      order_items.push({ id: id(), item_name: it.name, unit_price: unit, quantity: l.quantity, notes: l.notes,
        customisations: opts.map((o) => ({ group: o.group_name, option: o.option_name, price_delta: o.price_delta })) });
    }
    if (alcohol && !p.age_confirmed) return fail("C92: Please confirm you are 18 or older to order alcohol.");
    let fee = 0, table_id = null, delivery_zone_id = null;
    if (p.type === "delivery") {
      const z = T.delivery_zones_public.find((x) => x.id === p.delivery_zone_id);
      if (!z) return fail("C92: Please choose a delivery area in Lilongwe.");
      fee = z.fee; delivery_zone_id = z.id;
    } else {
      const t = T.tables.find((x) => x.qr_token === p.table_token);
      if (!t) return fail("C92: This table code is not valid. Please scan the QR code again.");
      table_id = t.id;
    }
    const order = { id: id(), order_number: `C92-20261203-${String(++orderSeq).padStart(4, "0")}`, idempotency_key: p.idempotency_key,
      customer_id: customer.id, type: p.type, status: "pending", subtotal, delivery_fee: fee, total: subtotal + fee,
      payment_method: p.payment_method, payment_status: "pending", delivery_address: p.delivery_address ?? null,
      delivery_phone: p.delivery_phone ?? null, special_instructions: p.special_instructions, age_confirmed: alcohol && p.age_confirmed,
      table_id, delivery_zone_id, order_items, created_at: new Date().toISOString() };
    T.orders.push(order);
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
      list = list.map((o) => ({ ...o, order_items: o.order_items ?? [] }));
    }
    if ((url.searchParams.get("select") ?? "").includes("tables(")) {
      list = list.map((o) => ({ ...o,
        tables: T.tables.find((t) => t.id === o.table_id) ?? null,
        delivery_zones: T.delivery_zones_public.find((z) => z.id === o.delivery_zone_id) ?? null }));
    }
    return respondRows(list);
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
      rows.push(row);
      inserted.push(row);
    }
    return wantsRep ? respondRows(inserted, 201) : json(res, 201, undefined);
  }

  if (req.method === "PATCH") {
    const patch = JSON.parse(bodyText);
    const matched = applyFilters(rows, url.searchParams);
    for (const r of matched) {
      Object.assign(r, patch);
      if (table === "customers" && patch.nickname) r.nickname_lower = patch.nickname.toLowerCase();
    }
    return wantsRep ? respondRows(matched) : json(res, 204, undefined);
  }

  return json(res, 405, { message: "mock: method not supported" });
}).listen(54398, () => console.log("backend mock up on 54398"));
