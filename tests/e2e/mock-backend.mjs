// Test-only stand-in for Supabase's REST API (PostgREST) + the SMS gateway. Stateful, in memory.
import http from "node:http";
import { randomUUID } from "node:crypto";

const T = { customers: [], customer_sessions: [], phone_otps: [], orders: [] };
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
