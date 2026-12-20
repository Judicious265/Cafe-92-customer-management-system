#!/usr/bin/env node
// Live smoke test for a deployed Cafe 92 site and its Supabase project.
// It only READS and sends requests that must be refused. It never creates orders or accounts and never prints keys.
//
//   node --env-file=.env.local scripts/smoke-live.mjs https://your-site.vercel.app
//
// Needs NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY (the public key, not the service-role key).
// Add --site-only to skip the Supabase checks.

const site = (process.argv[2] ?? process.env.NEXT_PUBLIC_SITE_URL ?? "").replace(/\/$/, "");
const siteOnly = process.argv.includes("--site-only");
const sbUrl = (process.env.NEXT_PUBLIC_SUPABASE_URL ?? "").replace(/\/$/, "");
const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "";
if (!/^https?:\/\//.test(site)) { console.error("Give the site address, e.g. node --env-file=.env.local scripts/smoke-live.mjs https://your-site.vercel.app"); process.exit(2); }
if (!siteOnly && (!sbUrl || !anon)) { console.error("NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY are needed (or pass --site-only)."); process.exit(2); }

let failed = 0, passed = 0;
const check = (name, ok, detail = "") => { if (ok) { passed++; console.log(`  PASS  ${name}`); } else { failed++; console.log(`  FAIL  ${name}${detail ? `\n        ${detail}` : ""}`); } };
const get = (url, init = {}) => fetch(url, { redirect: "manual", ...init });
const sb = (path, init = {}) => fetch(`${sbUrl}${path}`, { ...init, headers: { apikey: anon, authorization: `Bearer ${anon}`, "content-type": "application/json", ...(init.headers ?? {}) } });
const denied = (r) => [401, 403, 404, 405].includes(r.status);

console.log(`\nSite: ${site}`);
const home = await get(`${site}/`);
const html = await home.text();
check("homepage loads", home.status === 200, `status ${home.status}`);
const h = home.headers;
check("Content-Security-Policy is set and blocks framing and plugins", /frame-ancestors 'none'/.test(h.get("content-security-policy") ?? "") && /object-src 'none'/.test(h.get("content-security-policy") ?? ""));
check("HTTPS is enforced (Strict-Transport-Security)", /max-age=\d{7,}/.test(h.get("strict-transport-security") ?? "") || !site.startsWith("https://"));
check("browsers may not sniff content types or embed the site", h.get("x-content-type-options") === "nosniff" && h.get("x-frame-options") === "DENY");
check("referrer and permissions policies are set", !!h.get("referrer-policy") && !!h.get("permissions-policy"));
check("the framework banner header is hidden", !h.get("x-powered-by"));
check("the temporary design page is gone", (await get(`${site}/design`)).status === 404);

const redirectsTo = async (path, re) => { const r = await get(`${site}${path}`); return [301, 302, 303, 307, 308].includes(r.status) && re.test(r.headers.get("location") ?? ""); };
check("staff pages send visitors to the staff sign-in", await redirectsTo("/staff", /\/staff\/login/) && await redirectsTo("/staff/finance", /\/staff\/login/) && await redirectsTo("/staff/admin", /\/staff\/login/));
check("customer pages send visitors to sign in", await redirectsTo("/account", /\/login/) && await redirectsTo("/checkout", /\/login/));
const login = await get(`${site}/staff/login`);
check("staff sign-in page loads and is private", login.status === 200 && /no-store/.test(login.headers.get("cache-control") ?? ""));
const exp = await get(`${site}/staff/reports/export?section=summary&from=2026-01-01&to=2026-01-02`);
check("report downloads need a staff sign-in", [301, 302, 303, 307, 308, 401, 403].includes(exp.status), `status ${exp.status}`);
check("robots.txt keeps staff and account pages out of search", /Disallow: \/staff/.test(await (await get(`${site}/robots.txt`)).text()));

// No secret may ship to browsers: decode every key-shaped string in the page and its scripts and refuse a service-role key.
const scripts = [...html.matchAll(/(?:src|href)="(\/_next\/static\/[^"]+\.js[^"]*)"/g)].map((m) => m[1]).slice(0, 60);
let leaked = false, scanned = 0;
for (const s of scripts) {
  const js = await (await get(`${site}${s}`)).text(); scanned++;
  for (const m of js.matchAll(/eyJ[A-Za-z0-9_-]{10,}\.([A-Za-z0-9_-]{10,})\.[A-Za-z0-9_-]{10,}/g)) {
    try { if (JSON.parse(Buffer.from(m[1], "base64url").toString()).role === "service_role") leaked = true; } catch { /* not a token */ }
  }
}
for (const m of html.matchAll(/eyJ[A-Za-z0-9_-]{10,}\.([A-Za-z0-9_-]{10,})\.[A-Za-z0-9_-]{10,}/g)) {
  try { if (JSON.parse(Buffer.from(m[1], "base64url").toString()).role === "service_role") leaked = true; } catch { /* not a token */ }
}
check(`no service-role key in the page or its ${scanned} scripts`, !leaked);

if (!siteOnly) {
  console.log(`\nSupabase: ${new URL(sbUrl).host} (public key only)`);
  try { const claim = JSON.parse(Buffer.from(anon.split(".")[1], "base64url").toString()); check("the key you supplied is the public (anon) key", claim.role === "anon", `its role is "${claim.role}". Never put the service-role key in NEXT_PUBLIC_ settings.`); } catch { check("the key you supplied is a readable key", false); }
  const pub = await sb("/rest/v1/menu_items_public?select=id&limit=1");
  check("the public menu can be read", pub.status === 200, `status ${pub.status}. Did you run all migrations (001 to 014)?`);
  for (const t of ["orders", "order_items", "payments", "customers", "customer_sessions", "phone_otps", "employees", "notifications", "expenses", "audit_logs", "customer_feedback", "menu_items"]) {
    const r = await sb(`/rest/v1/${t}?select=*&limit=1`);
    const body = r.status === 200 ? await r.json() : [];
    check(`anonymous visitors cannot read ${t}`, denied(r) || (r.status === 200 && Array.isArray(body) && body.length === 0), `status ${r.status}, ${Array.isArray(body) ? body.length : "?"} rows. Run migration 014.`);
  }
  const w = await sb("/rest/v1/orders", { method: "POST", body: JSON.stringify({ customer_nickname: "smoke" }) });
  check("anonymous visitors cannot create orders directly", denied(w) || w.status === 400, `status ${w.status}`);
  const w2 = await sb("/rest/v1/menu_items", { method: "POST", body: JSON.stringify({ name: "smoke", price: 1 }) });
  check("anonymous visitors cannot change the menu", denied(w2) || w2.status === 400, `status ${w2.status}`);
  for (const fn of ["place_order", "advance_order", "confirm_payment", "submit_feedback", "admin_create_employee", "analytics_report", "hit_rate_limit"]) {
    const r = await sb(`/rest/v1/rpc/${fn}`, { method: "POST", body: "{}" });
    check(`anonymous visitors cannot run ${fn}`, denied(r) || r.status === 400, `status ${r.status}`);
  }
  const settings = await sb("/rest/v1/restaurant_settings?select=key");
  const keys = settings.status === 200 ? (await settings.json()).map((x) => x.key) : [];
  check("private settings (such as payment instructions) are not public", !keys.includes("payment_instructions") && !keys.includes("delay_thresholds"), `public keys: ${keys.join(", ")}`);
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
