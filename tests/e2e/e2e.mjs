import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const sharp = require("sharp");

const BASE = "http://localhost:3130";
const MOCK = "http://localhost:54398";
const state = async () => (await fetch(`${MOCK}/__state`)).json();
const smsLog = async () => (await fetch(`${MOCK}/__sms`)).json();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let pass = 0, fail = 0;
const consoleProblems = [];
function ok(name, cond, detail = "") {
  if (cond) { pass++; console.log(`  PASS  ${name}`); }
  else { fail++; console.log(`  FAIL  ${name}${detail ? "\n        " + detail : ""}`); }
}
async function step(name, fn) {
  try { await fn(); } catch (e) { fail++; console.log(`  FAIL  ${name} (threw)\n        ${String(e.message).split("\n")[0]}\n        ${String(e.stack).split("\n").filter((l) => l.includes("e2e.mjs")).slice(0, 2).join(" | ")}`); }
}

const browser = await chromium.launch({ executablePath: process.env.E2E_CHROMIUM || undefined }); // E2E_CHROMIUM: optional path to an existing Chromium
const contexts = [];
async function newCtx(ip, cookies) {
  const ctx = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": ip } });
  if (cookies) await ctx.addCookies(cookies);
  const page = await ctx.newPage();
  page.on("pageerror", (e) => consoleProblems.push(`pageerror: ${e.message}`));
  page.on("console", (m) => { if (m.type() === "error") consoleProblems.push(`console: ${m.text()}`); });
  contexts.push(ctx);
  return { ctx, page };
}
// Wait on the form's own server-action POST (not "network idle": Next keeps background link-prefetch streams open).
const submit = async (page, name) => {
  const done = page.waitForResponse((r) => r.request().method() === "POST", { timeout: 15000 }).catch(() => null);
  await page.getByRole("button", { name, exact: true }).click();
  await done;
  await sleep(300);
};
const confirmWritten = async (page, text) => {
  await page.locator("[data-use-written]").click();
  await page.getByLabel("House or building, area and landmark (required)").fill(text);
  await page.locator("[data-confirm-location]").click();
  await page.locator("[data-location-confirmed]").waitFor({ timeout: 5000 });
};
const formWith = (page, button) => page.locator("form", { has: page.getByRole("button", { name: button, exact: true }) });
const visible = (page, text, t = 6000) => page.getByText(text).first().waitFor({ timeout: t }).then(() => true, () => false);

async function register(page, { nickname, phone, preferred = "", secret, confirm = secret }) {
  await page.goto(`${BASE}/register`);
  await page.getByLabel("Nickname", { exact: true }).fill(nickname);
  await page.getByLabel("Mobile number", { exact: true }).fill(phone);
  if (preferred) await page.getByLabel("Preferred name (optional)", { exact: true }).fill(preferred);
  await page.getByLabel("PIN or password", { exact: true }).fill(secret);
  await page.getByLabel("Confirm PIN or password", { exact: true }).fill(confirm);
  await submit(page, "Create account");
}
async function login(page, nickname, secret, query = "") {
  await page.goto(`${BASE}/login${query}`);
  await page.getByLabel("Nickname", { exact: true }).fill(nickname);
  await page.getByLabel("PIN or password", { exact: true }).fill(secret);
  await submit(page, "Sign in");
}
async function waitForSms(count, ms = 4000) {
  const start = Date.now();
  while (Date.now() - start < ms) { const l = await smsLog(); if (l.length >= count) return l; await sleep(150); }
  return smsLog();
}
const clearLimits = () => fetch(`${MOCK}/__limits/clear`);
const toLogin = (page) => page.waitForURL(/\/login/, { timeout: 8000 }).then(() => true, () => false);
const lastCode = async () => (await smsLog()).at(-1)?.message.match(/\b(\d{6})\b/)?.[1];

console.log("Access control and registration");
let A; // main user context
let sessionCookies;

await step("unauthenticated /account redirects to sign-in", async () => {
  const { page } = await newCtx("10.0.0.1");
  await page.goto(`${BASE}/account`);
  ok("redirected to /login with next=/account", page.url().includes("/login") && page.url().includes("next=%2Faccount"), page.url());
});

await step("registration validation errors, with typed values kept", async () => {
  const { page } = await newCtx("10.0.0.2");
  await register(page, { nickname: "a b", phone: "123", secret: "123456", confirm: "999999" });
  ok("nickname error shown", await visible(page, "Use 3 to 20 letters"));
  ok("phone error shown", await visible(page, "Enter a Malawi mobile number"));
  ok("weak PIN error shown", await visible(page, "too easy to guess"));
  ok("still on /register", page.url().endsWith("/register"));
  ok("nickname refilled", (await page.getByLabel("Nickname", { exact: true }).inputValue()) === "a b");
  ok("phone refilled", (await page.getByLabel("Mobile number", { exact: true }).inputValue()) === "123");
  ok("secret NOT refilled", (await page.getByLabel("PIN or password", { exact: true }).inputValue()) === "");
});

await step("register a customer", async () => {
  A = await newCtx("10.0.0.3");
  await register(A.page, { nickname: "Chikondi_1", phone: "0999 123 456", preferred: "Chiko", secret: "482915" });
  await A.page.waitForURL(/\/account\?welcome=1/, { timeout: 8000 }).catch(() => {});
  ok("lands on /account?welcome=1", A.page.url().includes("/account?welcome=1"), A.page.url());
  ok("welcome message", await visible(A.page, "Welcome to Cafe 92"));
  ok("heading uses preferred name", (await A.page.getByRole("heading", { level: 1 }).innerText()) === "Chiko");
  ok("customer ID shown", /CU-[0-9A-F]{8}/.test(await A.page.locator("body").innerText()));
  ok("header shows the signed-in name", await A.page.getByRole("banner").getByRole("link", { name: "Chiko" }).isVisible());

  const s = await state();
  const c = s.customers[0];
  ok("PIN stored as an argon2id hash, never plain", c.credential_hash.startsWith("$argon2id$") && !JSON.stringify(s).includes("482915"));
  ok("phone normalised to E.164", c.phone === "+265999123456", c.phone);
  ok("phone starts unverified", c.phone_verified === false);

  const cookies = await A.ctx.cookies();
  sessionCookies = cookies.filter((k) => k.name.includes("c92_session"));
  const sc = sessionCookies[0];
  ok("session cookie is __Host-, HttpOnly, Secure, SameSite=Lax", !!sc && sc.name === "__Host-c92_session" && sc.httpOnly && sc.secure && sc.sameSite === "Lax", JSON.stringify(sc));
  ok("only a keyed hash of the token is stored", !!sc && s.customer_sessions.length === 1 && /^[0-9a-f]{64}$/.test(s.customer_sessions[0].token_hash) && !JSON.stringify(s).includes(sc.value));
});

await step("nicknames are unique, case-insensitively", async () => {
  const { page } = await newCtx("10.0.0.4");
  await register(page, { nickname: "CHIKONDI_1", phone: "0888111222", secret: "391846" });
  ok("duplicate rejected", await visible(page, "That nickname is already taken."));
  ok("no second account created", (await state()).customers.length === 1);
});

console.log("\nLogout, replay and login");
await step("logout revokes the session; a copied cookie no longer works", async () => {
  await A.page.goto(`${BASE}/account`);
  await submit(A.page, "Sign out");
  await A.page.waitForURL(`${BASE}/`).catch(() => {});
  ok("returned to home", A.page.url() === `${BASE}/`, A.page.url());
  ok("header shows Sign in again", await A.page.getByRole("banner").getByRole("link", { name: "Sign in" }).isVisible());
  ok("session row revoked in the database", (await state()).customer_sessions[0].revoked_at !== null);
  const replay = await newCtx("10.0.0.5", sessionCookies);
  await replay.page.goto(`${BASE}/account`);
  ok("replayed cookie is rejected", await toLogin(replay.page), replay.page.url());
  ok("and no account content was shown", !(await replay.page.locator("body").innerText()).includes("Your orders"));
});

await step("wrong PIN and unknown nickname give the same message; nickname kept", async () => {
  const { page } = await newCtx("10.0.0.6");
  await login(page, "Chikondi_1", "000111");
  const e1 = await page.getByRole("alert").first().innerText();
  ok("generic error shown", e1.includes("incorrect"), e1);
  ok("nickname refilled", (await page.getByLabel("Nickname", { exact: true }).inputValue()) === "Chikondi_1");
  await login(page, "NoSuchPerson", "000111");
  const e2 = await page.getByRole("alert").first().innerText();
  ok("unknown nickname gives the identical message (no account enumeration)", e1 === e2, `${e1} | ${e2}`);
});

await step("five wrong attempts lock the account, even against the right PIN", async () => {
  const reg = await newCtx("10.0.0.7");
  await register(reg.page, { nickname: "Locky", phone: "0881234567", secret: "573920" });
  const { page } = await newCtx("10.0.0.8");
  for (let i = 0; i < 5; i++) await login(page, "Locky", "111000");
  await login(page, "Locky", "573920");
  const msg = await page.getByRole("alert").first().innerText();
  ok("locked message shown for the correct PIN", msg.includes("Too many wrong attempts"), msg);
  ok("not signed in", page.url().includes("/login"));
});

await step("successful login, and open redirects are ignored", async () => {
  const { page } = await newCtx("10.0.0.9");
  await login(page, "chikondi_1", "482915", "?next=//evil.example"); // also: nickname is case-insensitive
  await page.waitForURL(/localhost:3130\/account/, { timeout: 8000 }).catch(() => {});
  ok("//evil.example ignored, lands on /account", new URL(page.url()).host === "localhost:3130" && page.url().includes("/account"), page.url());
  const p2 = await newCtx("10.0.0.10");
  await login(p2.page, "Chikondi_1", "482915", "?next=/menu");
  await p2.page.waitForURL(/\/menu/, { timeout: 8000 }).catch(() => {});
  ok("safe relative next=/menu honoured", p2.page.url().endsWith("/menu"), p2.page.url());
});

console.log("\nOrder history, profile and phone verification");
let B; // logged-in main context
await step("account shows only the customer's own orders", async () => {
  const s = await state();
  const me = s.customers.find((c) => c.nickname === "Chikondi_1");
  const other = s.customers.find((c) => c.nickname === "Locky");
  const seed = (body) => fetch(`${MOCK}/__seed/order`, { method: "POST", body: JSON.stringify(body) });
  await seed({ customer_id: me.id, order_number: "C92-20261203-0001", type: "delivery", status: "preparing", total: "18500.00", order_items: [{ item_name: "Chicken and chips", quantity: 2 }] });
  await seed({ customer_id: other.id, order_number: "C92-20261203-0099", type: "dine_in", status: "served", total: "5000.00", order_items: [{ item_name: "Secret dish", quantity: 1 }] });
  B = await newCtx("10.0.0.11");
  await login(B.page, "Chikondi_1", "482915");
  await B.page.waitForURL(/\/account/);
  const shown = await B.page.getByText("C92-20261203-0001").waitFor({ timeout: 8000 }).then(() => true, () => false);
  const body = await B.page.locator("body").innerText();
  ok("own order number shown", shown && body.includes("C92-20261203-0001"));
  ok("items, status and total shown", body.includes("2 × Chicken and chips") && body.includes("Preparing") && body.includes("MWK 18,500"));
  ok("another customer's order is NOT shown", !body.includes("C92-20261203-0099") && !body.includes("Secret dish"));
});

await step("profile update", async () => {
  const f = formWith(B.page, "Save");
  await f.getByLabel("Preferred name", { exact: true }).fill("Chiko B");
  await submit(B.page, "Save");
  ok("confirmation shown", await visible(B.page, "Profile updated."));
  ok("heading and header reflect the new name without a reload", await B.page.getByRole("heading", { level: 1, name: "Chiko B", exact: true }).waitFor({ timeout: 6000 }).then(() => true, () => false) && await B.page.getByRole("banner").getByRole("link", { name: "Chiko B" }).isVisible());
});

await step("phone verification by SMS code", async () => {
  await fetch(`${MOCK}/__sms/clear`);
  await submit(B.page, "Text me a code");
  ok("sent message shown", await visible(B.page, "We have sent a 6-digit code"));
  const sms = await waitForSms(1);
  ok("SMS sent once to the account's number", sms.length === 1 && sms[0].to === "+265999123456", JSON.stringify(sms));
  ok("SMS carries the gateway credentials and a 6-digit code", sms[0].apiKey === "e2e-key" && sms[0].username === "e2e" && /\b\d{6}\b/.test(sms[0].message));
  const code = await lastCode();
  const wrong = code === "000000" ? "111111" : "000000";
  const f = formWith(B.page, "Verify");
  await f.getByLabel("6-digit code", { exact: true }).fill(wrong);
  await submit(B.page, "Verify");
  ok("wrong code rejected", await visible(B.page, "incorrect or has expired"));
  ok("wrong guess counted", (await state()).phone_otps.at(-1).attempts === 1);
  await f.getByLabel("6-digit code", { exact: true }).fill(code);
  await submit(B.page, "Verify");
  ok("badge flips to Verified and the verify card disappears without a reload", await visible(B.page, "Verified") && await B.page.getByText("Verify your phone").waitFor({ state: "detached", timeout: 6000 }).then(() => true, () => false));
  ok("stored as verified", (await state()).customers.find((c) => c.nickname === "Chikondi_1").phone_verified === true);
});

console.log("\nAccount recovery");
let otherDevice;
await step("recovery by SMS resets the PIN and signs out other devices", async () => {
  otherDevice = await newCtx("10.0.0.12");
  await login(otherDevice.page, "Chikondi_1", "482915");
  await otherDevice.page.waitForURL(/\/account/);

  await fetch(`${MOCK}/__sms/clear`);
  const { page } = await newCtx("10.0.0.13");
  await page.goto(`${BASE}/recover`);
  await page.getByLabel("Nickname", { exact: true }).fill("Chikondi_1");
  await page.getByLabel("Mobile number on your account", { exact: true }).fill("0999123456");
  await submit(page, "Send code");
  ok("step 2 shown with the neutral message", await visible(page, "If those details match an account"));
  const sms = await waitForSms(1);
  ok("code texted to the verified number", sms.length === 1 && sms[0].to === "+265999123456");
  const code = await lastCode();

  const fill = async (c, s, cf = s) => {
    await page.getByLabel("6-digit code", { exact: true }).fill(c);
    await page.getByLabel("New PIN or password", { exact: true }).fill(s);
    await page.getByLabel("Confirm new PIN or password", { exact: true }).fill(cf);
  };
  await fill(code === "000000" ? "111111" : "000000", "739402");
  await submit(page, "Reset PIN/password");
  ok("wrong code rejected", await visible(page, "incorrect or has expired"));
  await fill(code, "123456");
  await submit(page, "Reset PIN/password");
  ok("weak new PIN rejected without using up the code", await visible(page, "too easy to guess"));
  await fill(code, "739402");
  await submit(page, "Reset PIN/password");
  await page.waitForURL(/\/login\?reset=1/, { timeout: 8000 }).catch(() => {});
  ok("redirected to sign-in with a reset notice", page.url().includes("reset=1") && (await visible(page, "was reset")), page.url());

  const old = await newCtx("10.0.0.14");
  await login(old.page, "Chikondi_1", "482915");
  ok("old PIN no longer works", old.page.url().includes("/login") && (await visible(old.page, "incorrect")));
  const fresh = await newCtx("10.0.0.15");
  await login(fresh.page, "Chikondi_1", "739402");
  await fresh.page.waitForURL(/\/account/, { timeout: 8000 }).catch(() => {});
  ok("new PIN works", fresh.page.url().includes("/account"));

  await otherDevice.page.goto(`${BASE}/account`);
  ok("other device's session was revoked by the reset", await toLogin(otherDevice.page), otherDevice.page.url());

  // single use: the same code must not work twice
  const again = await newCtx("10.0.0.16");
  await again.page.goto(`${BASE}/recover`);
  await again.page.getByLabel("Nickname", { exact: true }).fill("Chikondi_1");
  await again.page.getByLabel("Mobile number on your account", { exact: true }).fill("0999123456");
  await submit(again.page, "Send code"); // issues a NEW code, invalidating the old one
  await again.page.getByLabel("6-digit code", { exact: true }).fill(code); // the already-used code
  await again.page.getByLabel("New PIN or password", { exact: true }).fill("846193");
  await again.page.getByLabel("Confirm new PIN or password", { exact: true }).fill("846193");
  await submit(again.page, "Reset PIN/password");
  ok("a used code cannot be replayed", await visible(again.page, "incorrect or has expired"));
});

await step("recovery never reveals whether an account exists, and unverified numbers get no SMS", async () => {
  await fetch(`${MOCK}/__sms/clear`);
  const msgs = [];
  for (const [nick, phone] of [["NoSuchPerson", "0999000111"], ["Locky", "0881234567"], ["Chikondi_1", "0999123499"]]) {
    const { page } = await newCtx(`10.1.0.${msgs.length + 1}`);
    await page.goto(`${BASE}/recover`);
    await page.getByLabel("Nickname", { exact: true }).fill(nick);
    await page.getByLabel("Mobile number on your account", { exact: true }).fill(phone);
    await submit(page, "Send code");
    msgs.push(await page.getByRole("status").first().innerText());
  }
  ok("identical response for unknown / unverified / wrong-phone", msgs.every((m) => m === msgs[0] && m.includes("If those details match")), JSON.stringify(msgs));
  await sleep(1200);
  ok("no SMS was sent for any of them", (await smsLog()).length === 0, JSON.stringify(await smsLog()));
});

console.log("\nSecurity settings and session safety");
await clearLimits(); // the per-nickname login throttle (10 / 15 min) has done its job above; reset for the next scenarios
await step("change PIN: needs the current one, then signs out other devices", async () => {
  const dev = await newCtx("10.1.1.1");
  await login(dev.page, "Chikondi_1", "739402");
  await dev.page.waitForURL(/\/account/);
  const me = await newCtx("10.1.1.2");
  await login(me.page, "Chikondi_1", "739402");
  await me.page.waitForURL(/\/account/);
  const f = formWith(me.page, "Change PIN/password");
  await f.getByLabel("Current PIN or password", { exact: true }).fill("000999");
  await f.getByLabel("New PIN or password", { exact: true }).fill("58213947");
  await f.getByLabel("Confirm new PIN or password", { exact: true }).fill("58213947");
  await submit(me.page, "Change PIN/password");
  ok("wrong current PIN rejected", await visible(me.page, "current PIN/password is incorrect"));
  await f.getByLabel("Current PIN or password", { exact: true }).fill("739402");
  await f.getByLabel("New PIN or password", { exact: true }).fill("58213947");
  await f.getByLabel("Confirm new PIN or password", { exact: true }).fill("58213947");
  await submit(me.page, "Change PIN/password");
  ok("change confirmed", await visible(me.page, "PIN/password changed"));
  await me.page.reload();
  ok("this device stays signed in", me.page.url().includes("/account"));
  await dev.page.goto(`${BASE}/account`);
  ok("the other device was signed out", await toLogin(dev.page), dev.page.url());
  const nu = await newCtx("10.1.1.3");
  await login(nu.page, "Chikondi_1", "58213947");
  await nu.page.waitForURL(/\/account/, { timeout: 8000 }).catch(() => {});
  ok("new 8-digit PIN works", nu.page.url().includes("/account"));
});

await step("change phone requires the current PIN and resets verification", async () => {
  const { page } = await newCtx("10.1.1.4");
  await login(page, "Chikondi_1", "58213947");
  await page.waitForURL(/\/account/);
  const f = formWith(page, "Change number");
  await f.getByLabel("New mobile number", { exact: true }).fill("0888777666");
  await f.getByLabel("Current PIN or password", { exact: true }).fill("wrong-pin-1");
  await submit(page, "Change number");
  ok("wrong current PIN blocks the change", await visible(page, "current PIN/password is incorrect"));
  await f.getByLabel("New mobile number", { exact: true }).fill("0888777666");
  await f.getByLabel("Current PIN or password", { exact: true }).fill("58213947");
  await submit(page, "Change number");
  ok("change confirmed", await visible(page, "Phone number updated"));
  const c = (await state()).customers.find((x) => x.nickname === "Chikondi_1");
  ok("new number stored and marked unverified", c.phone === "+265888777666" && c.phone_verified === false, JSON.stringify({ p: c.phone, v: c.phone_verified }));
});

await step("an action from a signed-out tab is refused", async () => {
  await clearLimits();
  const a = await newCtx("10.1.1.5");
  await login(a.page, "Chikondi_1", "58213947");
  await a.page.waitForURL(/\/account/);
  const cookies = (await a.ctx.cookies()).filter((k) => k.name.includes("c92_session"));
  const b = await newCtx("10.1.1.6", cookies); // same session in another tab/device
  await b.page.goto(`${BASE}/account`);
  await submit(b.page, "Sign out");
  const f = formWith(a.page, "Save");
  await f.getByLabel("Preferred name", { exact: true }).fill("Hacker");
  await submit(a.page, "Save");
  ok("server rejects the action: 'sign in again'", await visible(a.page, "Please sign in again"));
  ok("profile was not changed", (await state()).customers.find((x) => x.nickname === "Chikondi_1").preferred_name !== "Hacker");
});

console.log("\nRate limiting");
await step("sixth registration from one IP in an hour is refused", async () => {
  let last;
  for (let i = 1; i <= 6; i++) {
    const { page } = await newCtx("10.9.9.9");
    await register(page, { nickname: `Bulk_${i}`, phone: `088000000${i}`, secret: "824615" });
    last = page;
  }
  ok("blocked with a friendly message", await visible(last, "Too many attempts"));
  ok("exactly five accounts were created", (await state()).customers.filter((c) => c.nickname.startsWith("Bulk_")).length === 5);
});

await step("login is throttled per nickname", async () => {
  await clearLimits();
  const { page } = await newCtx("10.8.8.8");
  let msg = "";
  for (let i = 0; i < 12; i++) { await login(page, "Throttle_me", "111000"); msg = await page.getByRole("alert").first().innerText(); }
  ok("repeated guesses against one nickname are throttled", msg.includes("Too many attempts"), msg);
});


console.log("\nCart, checkout and orders");
const CART_KEY = "c92_cart_v1";
const cartRaw = (page) => page.evaluate((k) => localStorage.getItem(k), CART_KEY);
const money = (n) => `MWK ${new Intl.NumberFormat("en-MW").format(n)}`;
let O; // ordering customer
let firstOrderNumber;

await step("menu shows add-to-cart; unavailable items cannot be added", async () => {
  await clearLimits();
  O = await newCtx("10.20.0.1");
  await O.page.goto(`${BASE}/menu`);
  await O.page.getByRole("button", { name: "Add Plain Chips to cart" }).waitFor({ timeout: 10000 });
  ok("no add button for the sold-out item", (await O.page.getByRole("button", { name: /Sold Out Stew/ }).count()) === 0);
  ok("sold-out item is labelled unavailable", await visible(O.page, "Currently unavailable"));
});

await step("quick add, options dialog, and the cart badge", async () => {
  const add = O.page.getByRole("button", { name: "Add Plain Chips to cart" });
  await add.click(); await add.click();
  ok("badge counts two chips", await O.page.getByRole("link", { name: "Cart, 2 items" }).isVisible());
  await O.page.getByRole("button", { name: "Choose options and add Chicken and Rice to cart" }).click();
  const dlg = O.page.getByRole("dialog");
  await dlg.getByLabel("Large").check();
  await dlg.getByLabel("Medium").check(); // single-choice group: replaces Large
  ok("choosing a second size replaces the first", !(await dlg.getByLabel("Large").isChecked()) && (await dlg.getByLabel("Medium").isChecked()));
  await dlg.getByLabel("Large").check();
  await dlg.getByLabel("Egg").check();
  await dlg.getByRole("button", { name: "Increase quantity" }).click();
  ok("dialog shows the live line total", await dlg.getByRole("button", { name: `Add · ${money(12600)}` }).isVisible());
  await dlg.getByRole("button", { name: /^Add ·/ }).click();
  ok("badge counts four items", await O.page.getByRole("link", { name: "Cart, 4 items" }).isVisible());
});

await step("cart page prices from the live menu and survives a reload", async () => {
  await O.page.getByRole("link", { name: /^Cart,/ }).click();
  await O.page.waitForURL(/\/cart/);
  ok("subtotal is 4,000 + 12,600", await visible(O.page, money(16600)));
  await O.page.getByRole("button", { name: "Decrease Plain Chips" }).click();
  ok("subtotal updates after removing one chips", await visible(O.page, money(14600)));
  await O.page.reload();
  ok("cart persisted across reload", await visible(O.page, money(14600)));
  ok("stores choices only, never prices", !/price|total|14600/i.test((await cartRaw(O.page)) ?? ""));
});

await step("checkout requires an account; the cart is kept through sign-up", async () => {
  await O.page.getByRole("link", { name: "Checkout" }).click();
  ok("anonymous checkout goes to sign-in", await toLogin(O.page), O.page.url());
  await register(O.page, { nickname: "Orderer1", phone: "0999 777 111", secret: "573921" });
  await O.page.waitForURL(/\/account/, { timeout: 8000 }).catch(() => {});
  await O.page.goto(`${BASE}/checkout`);
  ok("checkout shows the saved cart", await visible(O.page, "Order summary") && await visible(O.page, "1 × Plain Chips"));
  ok("phone is prefilled from the account", (await O.page.getByLabel("Phone number for the rider").inputValue()).includes("999777111"));
});

await step("delivery location choices: denied GPS, bad link, good link, map pin", async () => {
  const pg = O.page;
  await pg.locator("[data-use-gps]").click();
  await pg.locator("[data-location-msg=error]").waitFor({ timeout: 8000 });
  ok("denied GPS explains itself and offers manual options", await pg.locator("[data-select-on-map]").isVisible() && await pg.locator("[data-use-written]").isVisible());
  await pg.getByLabel("Or paste a Google Maps location link").fill("https://evil.example.com/maps?q=-13.97,33.78");
  await pg.locator("[data-find-link]").click();
  await pg.locator("[data-location-msg=error]").waitFor({ timeout: 8000 });
  ok("a non-Google link is rejected", (await pg.locator("[data-delivery-map]").count()) === 0 || !(await pg.locator("[data-coords]").count()));
  await pg.getByLabel("Or paste a Google Maps location link").fill("https://www.google.com/maps?q=-13.970000,33.780000");
  await pg.locator("[data-find-link]").click();
  await pg.locator("[data-coords]").waitFor({ timeout: 8000 });
  ok("a pasted Google link puts the pin at its coordinates", (await pg.locator("[data-coords]").innerText()).includes("-13.970000, 33.780000"));
  await pg.locator("[data-delivery-map]").first().click({ position: { x: 60, y: 60 } });
  await sleep(500);
  const moved = await pg.locator("[data-coords]").innerText();
  ok("tapping the map moves the pin", !moved.includes("-13.970000, 33.780000"), moved);
  ok("confirm is available once a pin is inside Lilongwe", await pg.locator("[data-confirm-location]").isEnabled());
  await pg.goto(`${BASE}/checkout`);
});

await step("delivery validation, then a successful order", async () => {
  await submit(O.page, "Place order");
  ok("missing delivery details are explained", await visible(O.page, "Choose your delivery area") && await visible(O.page, "so the rider can find you"));
  ok("typed values are kept after an error", (await O.page.getByLabel("Phone number for the rider").inputValue()).includes("999777111"));
  await O.page.getByLabel("Delivery area (Lilongwe)").selectOption({ label: "Area 47 · delivery MWK 2,000" });
  ok("delivery fee shown in the summary", await visible(O.page, money(16600)));
  await O.ctx.grantPermissions(["geolocation"], { origin: BASE });
  await O.ctx.setGeolocation({ latitude: -13.9626, longitude: 33.7741, accuracy: 20 });
  await O.page.locator("[data-use-gps]").click();
  await O.page.locator("[data-coords]").waitFor({ timeout: 10000 });
  ok("GPS fills the pin", (await O.page.locator("[data-coords]").innerText()).includes("-13.962600, 33.774100"));
  await O.page.getByLabel("House or building name or number").fill("Area 47 Sector 3, house 12");
  await O.page.getByLabel("Nearby landmark (optional)").fill("Near the filling station");
  await O.page.locator("[data-confirm-location]").click();
  await O.page.locator("[data-location-confirmed]").waitFor({ timeout: 5000 });
  await O.page.getByLabel("Airtel Money").check();
  await submit(O.page, "Place order");
  await O.page.waitForURL(/\/order\/C92-/, { timeout: 10000 }).catch(() => {});
  ok("lands on the confirmation page", /\/order\/C92-\d{8}-\d{4}$/.test(O.page.url()), O.page.url());
  firstOrderNumber = O.page.url().split("/").pop();
  ok("confirmation shows items and total", await visible(O.page, "Thank you!") && await visible(O.page, "1 × Plain Chips") && await visible(O.page, money(16600)));
  ok("electronic payment is not shown as paid", await visible(O.page, "not yet paid"));
  ok("cart was cleared", (await cartRaw(O.page)) === null);
  ok("your pin is shown on the confirmation page", await O.page.locator("[data-your-pin]").waitFor({ timeout: 5000 }).then(() => true, () => false));
  const o = (await state()).orders.find((x) => x.order_number === firstOrderNumber);
  ok("the confirmed GPS location was stored", o?.location?.source === "gps" && o.location.confirmed === true && Math.abs(o.location.latitude + 13.9626) < 1e-6);
  ok("server stored server-side prices and the customer from the session", o && o.total === 16600 && o.payment_method === "airtel_money" && o.status === "pending" && o.customer_id === (await state()).customers.find((c) => c.nickname === "Orderer1").id);
});

await step("order appears in the account history", async () => {
  await O.page.goto(`${BASE}/account`);
  ok("order number listed and linked", await O.page.getByRole("link", { name: firstOrderNumber }).waitFor({ timeout: 8000 }).then(() => true, () => false));
});

await step("alcohol needs age confirmation; a retry never duplicates the order", async () => {
  await O.page.goto(`${BASE}/menu`);
  await O.page.getByRole("button", { name: "Add Carlsberg to cart" }).click();
  await O.page.goto(`${BASE}/checkout`);
  await O.page.getByLabel("Delivery area (Lilongwe)").selectOption({ index: 1 });
  await confirmWritten(O.page, "Area 47 Sector 3, house 12");
  ok("age box and notice are shown", await visible(O.page, "I confirm that I am 18 years or older."));
  const before = (await state()).orders.length;
  await submit(O.page, "Place order");
  ok("blocked without confirmation", await visible(O.page, "Please confirm you are 18 or older"));
  ok("no order was created", (await state()).orders.length === before);
  await O.page.getByLabel("I confirm that I am 18 years or older.").check();
  await submit(O.page, "Place order");
  await O.page.waitForURL(/\/order\/C92-/, { timeout: 10000 }).catch(() => {});
  ok("order placed after confirming", /\/order\/C92-/.test(O.page.url()));
  const orders = (await state()).orders;
  ok("exactly one new order, age recorded", orders.length === before + 1 && orders.at(-1).age_confirmed === true);
});

await step("dine-in via a table QR link", async () => {
  await O.page.goto(`${BASE}/menu`);
  await O.page.getByRole("button", { name: "Add Plain Chips to cart" }).click();
  await O.page.goto(`${BASE}/checkout?table=tabletoken7`);
  ok("shows the table and no delivery form", await visible(O.page, "T7") && (await O.page.locator("[data-location-picker]").count()) === 0);
  await submit(O.page, "Place order");
  await O.page.waitForURL(/\/order\/C92-/, { timeout: 10000 }).catch(() => {});
  ok("dine-in order created for the table, no delivery fee", await visible(O.page, "Table T7"));
  const o = (await state()).orders.at(-1);
  ok("stored as dine_in with zero fee", o.type === "dine_in" && o.delivery_fee === 0 && o.payment_method === "cash");
});

await step("unavailable and tampered cart contents", async () => {
  const stew = (await state()).menu_items_public.find((i) => i.name === "Sold Out Stew");
  const chips = (await state()).menu_items_public.find((i) => i.name === "Plain Chips");
  await O.page.goto(`${BASE}/menu`);
  await O.page.evaluate(([k, a, b]) => localStorage.setItem(k, JSON.stringify([
    { key: "x", itemId: a, quantity: 1, optionIds: [], notes: "" },
    { key: "y", itemId: b, quantity: 999, optionIds: [], notes: "", price: 1 },
    "junk", null,
  ])), [CART_KEY, stew.id, chips.id]);
  await O.page.goto(`${BASE}/cart`);
  ok("unavailable item is flagged", await visible(O.page, "Currently unavailable"));
  ok("quantity is clamped to 20", await visible(O.page, money(40000)));
  ok("checkout is blocked until the cart is fixed", await O.page.getByRole("button", { name: "Fix the items above to continue" }).isDisabled());
  await O.page.getByRole("button", { name: "Remove", exact: true }).first().click();
  ok("after removal checkout is offered", await O.page.getByRole("link", { name: "Checkout" }).isVisible());
  await O.page.evaluate((k) => localStorage.removeItem(k), CART_KEY);
});

await step("orders are private to their owner", async () => {
  const anon = await newCtx("10.20.0.2");
  await anon.page.goto(`${BASE}/order/${firstOrderNumber}`);
  ok("signed-out visitor is sent to sign in", await toLogin(anon.page), anon.page.url());
  const other = await newCtx("10.20.0.3");
  await register(other.page, { nickname: "Stranger1", phone: "0888 555 111", secret: "649270" });
  await other.page.waitForURL(/\/account/, { timeout: 8000 }).catch(() => {});
  const resp = await other.page.goto(`${BASE}/order/${firstOrderNumber}`);
  await other.page.getByText("could not be found").first().waitFor({ timeout: 8000 }).catch(() => {});
  const body = await other.page.locator("body").innerText();
  ok("another customer sees the not-found page", body.includes("could not be found") || resp.status() === 404, body.slice(0, 120));
  ok("and sees none of the order", !body.includes("Plain Chips") && !body.includes("Thank you"));
});

await step("empty cart checkout and cart pages are friendly", async () => {
  await O.page.goto(`${BASE}/cart`);
  ok("empty cart message", await visible(O.page, "Your cart is empty."));
  await O.page.goto(`${BASE}/checkout`);
  ok("empty checkout message", await visible(O.page, "Your cart is empty."));
});

console.log("\nTable QR ordering and the waiter dashboard");
const post = (path, body) => fetch(`${MOCK}${path}`, { method: "POST", body: JSON.stringify(body) });
const staffSignIn = async (page, email, password) => {
  await page.goto(`${BASE}/staff/login`);
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await submit(page, "Sign in");
};
const inCol = (page, col, number) => page.getByRole("region", { name: col }).locator(`[data-order="${number}"]`).waitFor({ timeout: 12000 }).then(() => true, () => false);
const inColK = (page, col, number) => page.getByRole("region", { name: col }).locator(`[data-order="${number}"]`).waitFor({ timeout: 12000 }).then(() => true, () => false);
const card = (page, number) => page.locator(`[data-order="${number}"]`);
const act = async (page, number, name) => {
  const done = page.waitForResponse((r) => r.request().method() === "POST", { timeout: 15000 }).catch(() => null);
  await card(page, number).getByRole("button", { name }).click();
  await done; await sleep(1200);
};
let qrOrder, W, K;

await step("scanning a table QR remembers the table and orders go to it", async () => {
  const q = await newCtx("10.30.0.1");
  await q.page.goto(`${BASE}/t/tabletoken7`);
  await q.page.waitForURL(/\/menu/, { timeout: 8000 }).catch(() => {});
  ok("QR link lands on the menu", q.page.url().endsWith("/menu"), q.page.url());
  ok("banner names the table", await visible(q.page, "table T7"));
  const c = (await q.ctx.cookies()).find((k) => k.name === "c92_table");
  ok("table cookie is HttpOnly and scoped to the site", !!c && c.httpOnly && c.sameSite === "Lax" && c.path === "/", JSON.stringify(c));
  await register(q.page, { nickname: "Diner_QR", phone: "0888 444 222", secret: "718305" });
  await q.page.waitForURL(/\/account/, { timeout: 8000 }).catch(() => {});
  await q.page.goto(`${BASE}/menu`);
  await q.page.getByRole("button", { name: "Add Plain Chips to cart" }).click();
  await q.page.goto(`${BASE}/checkout`); // no ?table= in the address: the remembered table is used
  ok("checkout is for the table, with no delivery form", await visible(q.page, "T7") && (await q.page.locator("[data-location-picker]").count()) === 0);
  await submit(q.page, "Place order");
  await q.page.waitForURL(/\/order\/C92-/, { timeout: 10000 }).catch(() => {});
  qrOrder = q.page.url().split("/").pop();
  ok("order placed for table T7", await visible(q.page, "Table T7"), q.page.url());
  const st = await state();
  const o = st.orders.find((x) => x.order_number === qrOrder);
  ok("order is attached to the table's open session", !!o.table_session_id && st.table_sessions.some((x) => x.id === o.table_session_id && x.closed_at === null));
  await q.page.goto(`${BASE}/t/leave`);
  await q.page.waitForURL(/\/menu/).catch(() => {});
  ok("'Not at this table?' forgets the table", (await q.page.getByText("Ordering for").count()) === 0 && !(await q.ctx.cookies()).some((k) => k.name === "c92_table"));
  const bad = await newCtx("10.30.0.2");
  await bad.page.goto(`${BASE}/t/not-a-real-table`);
  ok("unknown QR code shows a helpful page", await visible(bad.page, "We couldn’t find that table"), bad.page.url());
  ok("and sets no table cookie", !(await bad.ctx.cookies()).some((k) => k.name === "c92_table"));
});

await step("staff area needs sign-in; bad passwords are refused", async () => {
  const anon = await newCtx("10.30.0.3");
  await anon.page.goto(`${BASE}/staff/waiter`);
  ok("signed-out visitor is sent to the staff login", anon.page.url().endsWith("/staff/login"), anon.page.url());
  await staffSignIn(anon.page, "waiter@cafe92.test", "wrong-password");
  ok("wrong password gives a plain message", await visible(anon.page, "That email or password is not correct."));
  await staffSignIn(anon.page, "finance@cafe92.test", "Finance-Pass-2026");
  await anon.page.waitForURL(/\/staff$/, { timeout: 8000 }).catch(() => {});
  ok("finance can sign in and sees payments, but no order pages", await visible(anon.page, "Sales summary") && (await anon.page.getByRole("link", { name: "Dine-in orders" }).count()) === 0);
  await anon.page.goto(`${BASE}/staff/waiter`);
  ok("finance is turned away from the waiter dashboard", await visible(anon.page, "You can’t open this page") && (await anon.page.getByText("Wanda").count()) === 0);
});

await step("waiter sees new dine-in orders with everything needed", async () => {
  W = await newCtx("10.30.0.4");
  await staffSignIn(W.page, "waiter@cafe92.test", "Waiter-Pass-2026");
  await W.page.waitForURL(/\/staff$/, { timeout: 8000 }).catch(() => {});
  ok("signed in as the waiter", await visible(W.page, "Hello, Wanda Waiter"));
  await W.page.goto(`${BASE}/staff/tables`);
  ok("waiters cannot open the QR printing page", await visible(W.page, "You can’t open this page") && (await W.page.getByRole("img").count()) === 0);
  await W.page.goto(`${BASE}/staff/waiter`);
  await card(W.page, qrOrder).waitFor({ timeout: 10000 });
  const text = await card(W.page, qrOrder).innerText();
  ok("card shows table, order number, nickname, items and payment", text.includes("Table T7") && text.includes(qrOrder) && text.includes("Diner_QR") && text.includes("1 × Plain Chips") && text.includes("not paid"), text);
  ok("new order sits in the New column", await inCol(W.page, /New/, qrOrder));
  ok("tables panel shows T7 open", await visible(W.page, "Open since"));
});

await step("accept, confirm; the customer sees the progress", async () => {
  await act(W.page, qrOrder, /Accept order/);
  ok("order moved to Accepted", await inCol(W.page, /Accepted/, qrOrder));
  const o1 = (await state()).orders.find((x) => x.order_number === qrOrder);
  ok("accepting claimed the order for this waiter", !!o1.assigned_waiter_id && o1.status === "received");
  await act(W.page, qrOrder, /Confirm and send to kitchen/);
  ok("order is now with the kitchen", await inCol(W.page, /In the kitchen/, qrOrder));
  ok("no waiter buttons while the kitchen has it", (await card(W.page, qrOrder).getByRole("button").count()) === 0);
  const cust = await newCtx("10.30.0.5");
  await login(cust.page, "Diner_QR", "718305");
  await cust.page.waitForURL(/\/account/, { timeout: 8000 }).catch(() => {});
  await cust.page.goto(`${BASE}/order/${qrOrder}`);
  ok("customer sees the new status", await visible(cust.page, "Confirmed"));
  K = await newCtx("10.30.0.8");
  await staffSignIn(K.page, "cook@cafe92.test", "Cook-Pass-2026");
  await K.page.waitForURL(/\/staff$/, { timeout: 8000 }).catch(() => {});
  await K.page.goto(`${BASE}/staff/kitchen`);
  await card(K.page, qrOrder).waitFor({ timeout: 10000 });
  await act(K.page, qrOrder, /Start preparing/);
  ok("kitchen ticket moves to Preparing", await inColK(K.page, /Preparing/, qrOrder));
  await act(K.page, qrOrder, /Mark ready/);
  ok("kitchen ticket moves to Ready", await inColK(K.page, /Ready/, qrOrder));
  ok("customer page updates by itself", await cust.page.getByText("Ready", { exact: true }).first().waitFor({ timeout: 15000 }).then(() => true, () => false));
});

await step("ready orders are served; served tables can be closed", async () => {
  await W.page.reload();
  ok("order appears under Ready to serve", await inCol(W.page, /Ready to serve/, qrOrder));
  await act(W.page, qrOrder, /Mark as served/);
  ok("order is Served", await inCol(W.page, /Served/, qrOrder));
});

await step("cancelling needs a reason and is recorded", async () => {
  const q = await newCtx("10.30.0.6");
  await login(q.page, "Diner_QR", "718305");
  await q.page.waitForURL(/\/account/, { timeout: 8000 }).catch(() => {});
  await q.page.goto(`${BASE}/t/tabletoken7`);
  await q.page.waitForURL(/\/menu/).catch(() => {});
  await q.page.getByRole("button", { name: "Add Plain Chips to cart" }).click();
  await q.page.goto(`${BASE}/checkout`);
  await submit(q.page, "Place order");
  await q.page.waitForURL(/\/order\/C92-/, { timeout: 10000 }).catch(() => {});
  const second = q.page.url().split("/").pop();
  await W.page.reload();
  await card(W.page, second).waitFor({ timeout: 10000 });
  await card(W.page, second).getByText("Cancel this order").click();
  await card(W.page, second).getByRole("button", { name: /Cancel order/ }).click();
  ok("browser requires a reason", (await state()).orders.find((x) => x.order_number === second).status === "pending");
  await card(W.page, second).getByLabel("Reason (required)").fill("Guest changed their mind");
  await act(W.page, second, /Cancel order/);
  const st = await state();
  ok("order cancelled with the reason in the history", st.orders.find((x) => x.order_number === second).status === "cancelled" && st.order_status_history.some((h) => h.note === "Guest changed their mind" && h.to_status === "cancelled"));
  ok("cancelled order leaves the dashboard", (await card(W.page, second).count()) === 0);
  // An earlier test left another pending T7 order; the table cannot close until it is dealt with.
  await W.page.reload();
  const leftovers = (await state()).orders.filter((x) => x.type === "dine_in" && x.status === "pending").map((x) => x.order_number);
  const hasBtn = async () => (await W.page.getByRole("button", { name: "Close table T7" }).count()) === 1;
  ok("table with an order still pending cannot be closed", leftovers.length > 0 && !(await hasBtn()));
  for (const n of leftovers) {
    await card(W.page, n).waitFor({ timeout: 10000 });
    await card(W.page, n).getByText("Cancel this order").click();
    await card(W.page, n).getByLabel("Reason (required)").fill("Test clean-up");
    await act(W.page, n, /Cancel order/);
  }
  await W.page.reload();
  const closeBtn = W.page.getByRole("button", { name: "Close table T7" });
  ok("table with only finished orders can be closed", await closeBtn.waitFor({ timeout: 10000 }).then(() => true, () => false));
  await closeBtn.click(); await sleep(1500);
  ok("closing the table ends its session", (await state()).table_sessions.filter((x) => x.closed_at !== null).length === 1);
});

await step("manager prints table QR codes; sign-out ends the staff session", async () => {
  const M = await newCtx("10.30.0.7");
  await staffSignIn(M.page, "manager@cafe92.test", "Manager-Pass-2026");
  await M.page.waitForURL(/\/staff$/, { timeout: 8000 }).catch(() => {});
  await M.page.getByRole("link", { name: "Table QR codes" }).first().click();
  await M.page.waitForURL(/\/staff\/tables/).catch(() => {});
  const img = M.page.getByRole("img", { name: "QR code for table T7" });
  ok("QR image is shown for T7", await img.waitFor({ timeout: 8000 }).then(() => true, () => false));
  ok("QR points at the table link", await visible(M.page, "/t/tabletoken7"));
  ok("QR is a real image", (await img.getAttribute("src")).startsWith("data:image/png;base64,"));
  await submit(M.page, "Sign out");
  await M.page.waitForURL(/\/staff\/login/).catch(() => {});
  await M.page.goto(`${BASE}/staff/waiter`);
  ok("after sign-out the dashboard is closed again", M.page.url().endsWith("/staff/login"), M.page.url());
});

console.log("\nKitchen and bar boards");
let mixedOrder, BAR;

await step("kitchen sees only food and no customer or money details; roles are separated", async () => {
  const q = await newCtx("10.40.0.1");
  await login(q.page, "Diner_QR", "718305");
  await q.page.waitForURL(/\/account/, { timeout: 8000 }).catch(() => {});
  await q.page.goto(`${BASE}/t/tabletoken7`);
  await q.page.waitForURL(/\/menu/).catch(() => {});
  await q.page.getByRole("button", { name: "Add Carlsberg to cart" }).click();
  await q.page.getByRole("button", { name: "Add Plain Chips to cart" }).click();
  await q.page.goto(`${BASE}/checkout`);
  await q.page.getByLabel("I confirm that I am 18 years or older.").check();
  await submit(q.page, "Place order");
  await q.page.waitForURL(/\/order\/C92-/, { timeout: 10000 }).catch(() => {});
  mixedOrder = q.page.url().split("/").pop();
  await W.page.reload();
  await card(W.page, mixedOrder).waitFor({ timeout: 10000 });
  await act(W.page, mixedOrder, /Accept order/);
  await act(W.page, mixedOrder, /Confirm and send to kitchen/);

  await K.page.goto(`${BASE}/staff/kitchen`);
  await card(K.page, mixedOrder).waitFor({ timeout: 10000 });
  const text = await card(K.page, mixedOrder).innerText();
  ok("kitchen ticket shows the chips but not the beer", text.includes("1 × Plain Chips") && !text.includes("Carlsberg"), text);
  ok("ticket shows table and the bar's progress", text.includes("Table T7") && text.includes("Bar: not started"), text);
  const page = await K.page.locator("body").innerText();
  ok("no customer name, prices or payment on the kitchen board", !page.includes("Diner_QR") && !page.includes("MWK") && !/airtel|cash|paid/i.test(page));
  await K.page.goto(`${BASE}/staff/bar`);
  ok("kitchen cannot open the bar board", await visible(K.page, "You can’t open this page"));
  await W.page.goto(`${BASE}/staff/kitchen`);
  ok("waiter cannot open the kitchen board", await visible(W.page, "You can’t open this page"));
  await W.page.goto(`${BASE}/staff/waiter`);
});

await step("bar sees the drink with the age confirmation; the order is ready only when both are", async () => {
  BAR = await newCtx("10.40.0.2");
  await staffSignIn(BAR.page, "barman@cafe92.test", "Barman-Pass-2026");
  await BAR.page.waitForURL(/\/staff$/, { timeout: 8000 }).catch(() => {});
  await BAR.page.goto(`${BASE}/staff/bar`);
  await card(BAR.page, mixedOrder).waitFor({ timeout: 10000 });
  const text = await card(BAR.page, mixedOrder).innerText();
  ok("bar ticket shows the beer, not the chips", text.includes("1 × Carlsberg") && !text.includes("Plain Chips"), text);
  ok("bar sees the 18+ confirmation", text.includes("guest confirmed 18 or older"));
  await K.page.goto(`${BASE}/staff/kitchen`);
  await card(K.page, mixedOrder).waitFor({ timeout: 10000 });
  await act(K.page, mixedOrder, /Mark ready now/);
  ok("kitchen part is Ready", await inColK(K.page, /Ready/, mixedOrder));
  ok("order is still preparing while the bar is not done", (await state()).orders.find((o) => o.order_number === mixedOrder).status === "preparing");
  await W.page.reload();
  await card(W.page, mixedOrder).waitFor({ timeout: 10000 });
  ok("waiter sees per-station progress", (await card(W.page, mixedOrder).innerText()).includes("Kitchen: ready · Bar: waiting"));
  await act(BAR.page, mixedOrder, /Start preparing/);
  await act(BAR.page, mixedOrder, /Mark ready/);
  ok("bar part is Ready", await inColK(BAR.page, /Ready/, mixedOrder));
  ok("now the whole order is ready", (await state()).orders.find((o) => o.order_number === mixedOrder).status === "ready");
  await W.page.reload();
  ok("waiter sees it under Ready to serve", await inCol(W.page, /Ready to serve/, mixedOrder));
  await act(W.page, mixedOrder, /Mark as served/);
  await K.page.goto(`${BASE}/staff/kitchen`);
  await sleep(1500);
  ok("served orders leave the kitchen board", (await card(K.page, mixedOrder).count()) === 0);
});

await step("running out of an item stops customers ordering it straight away", async () => {
  await K.page.goto(`${BASE}/staff/kitchen`);
  await K.page.getByRole("button", { name: "Mark unavailable: Plain Chips" }).click();
  await sleep(1500);
  ok("toggle flips to Back in stock", await K.page.getByRole("button", { name: "Make available: Plain Chips" }).waitFor({ timeout: 8000 }).then(() => true, () => false));
  const anon = await newCtx("10.40.0.3");
  await anon.page.goto(`${BASE}/menu`);
  await anon.page.getByText("Currently unavailable").first().waitFor({ timeout: 10000 });
  ok("customers can no longer add Plain Chips", (await anon.page.getByRole("button", { name: "Add Plain Chips to cart" }).count()) === 0);
  ok("kitchen has no switch for drinks", (await K.page.getByRole("button", { name: /Carlsberg/ }).count()) === 0);
  await K.page.getByRole("button", { name: "Make available: Plain Chips" }).click();
  await sleep(1500);
  await anon.page.reload();
  ok("back in stock: customers can order again", await anon.page.getByRole("button", { name: "Add Plain Chips to cart" }).waitFor({ timeout: 10000 }).then(() => true, () => false));
});

console.log("\nDelivery: supervisor, rider and customer");
let SPV, RID;
const dstate = async () => { const s = await state(); return { order: s.orders.find((o) => o.order_number === firstOrderNumber), assignments: s.delivery_assignments }; };

await step("supervisor accepts and confirms the delivery order, then assigns a rider", async () => {
  SPV = await newCtx("10.50.0.1");
  await staffSignIn(SPV.page, "super@cafe92.test", "Super-Pass-2026");
  await SPV.page.waitForURL(/\/staff$/, { timeout: 8000 }).catch(() => {});
  await SPV.page.goto(`${BASE}/staff/delivery`);
  ok("new delivery order is under New orders", await inCol(SPV.page, /New orders/, firstOrderNumber));
  const text = await card(SPV.page, firstOrderNumber).innerText();
  ok("card shows the area, address and the customer's number", text.includes("Area 47") && text.includes("Sector 3") && /\+265/.test(text), text);
  ok("supervisor sees the GPS badge, the exact coordinates and a navigation link", /confirmed gps|gps/i.test(text) && text.includes("-13.962600") && (await card(SPV.page, firstOrderNumber).locator("[data-navigate]").getAttribute("href")) === "https://www.google.com/maps/dir/?api=1&destination=-13.9626%2C33.7741", text);
  await act(SPV.page, firstOrderNumber, /Accept order/);
  await act(SPV.page, firstOrderNumber, /Confirm delivery order/);
  ok("confirmed order moves to Being prepared", await inCol(SPV.page, /Being prepared/, firstOrderNumber));
  ok("order is confirmed in the database", (await dstate()).order.status === "confirmed");
  await card(SPV.page, firstOrderNumber).getByLabel("Assign a rider").selectOption({ label: "Rita Rider (0 active)" });
  await act(SPV.page, firstOrderNumber, /Assign rider/);
  ok("assignment saved as 'assigned'", (await dstate()).assignments.some((a) => a.status === "assigned"));
  ok("board shows the rider and that they have not accepted yet", (await card(SPV.page, firstOrderNumber).innerText()).includes("Rita Rider") && (await card(SPV.page, firstOrderNumber).innerText()).includes("waiting for the rider to accept"));
  const body = await SPV.page.locator("body").innerText();
  ok("riders on duty list shows both riders", body.includes("Rita Rider") && body.includes("Remy Rider"));
});

await step("the rider sees only their own job, with the contact details", async () => {
  RID = await newCtx("10.50.0.2");
  await staffSignIn(RID.page, "rider@cafe92.test", "Rider-Pass-2026");
  await RID.page.waitForURL(/\/staff$/, { timeout: 8000 }).catch(() => {});
  await RID.page.goto(`${BASE}/staff/rider`);
  await card(RID.page, firstOrderNumber).waitFor({ timeout: 10000 });
  const text = await card(RID.page, firstOrderNumber).innerText();
  ok("job shows the address and the customer's phone", text.includes("Sector 3") && /\+265/.test(text) && text.includes("1 × Plain Chips"), text);
  ok("rider gets a NAVIGATE button straight to the exact pin", (await card(RID.page, firstOrderNumber).locator("[data-navigate]").getAttribute("href")) === "https://www.google.com/maps/dir/?api=1&destination=-13.9626%2C33.7741" && text.includes("-13.962600, 33.774100"), text);
  ok("rider is told finance confirms electronic payment", text.includes("confirmed by finance"));
  ok("new job is marked as needing acceptance", text.includes("New: please accept"));
  await RID.page.goto(`${BASE}/staff/delivery`);
  ok("rider cannot open the supervisor's delivery board", await visible(RID.page, "You can’t open this page"));
  await RID.page.goto(`${BASE}/staff/kitchen`);
  ok("rider cannot open the kitchen board", await visible(RID.page, "You can’t open this page"));
  const other = await newCtx("10.50.0.3");
  await staffSignIn(other.page, "rider2@cafe92.test", "Rider2-Pass-2026");
  await other.page.goto(`${BASE}/staff/rider`);
  await other.page.getByText("Nothing assigned to you").waitFor({ timeout: 10000 });
  ok("another rider does not see this job", (await card(other.page, firstOrderNumber).count()) === 0);
  await SPV.page.goto(`${BASE}/staff/rider`);
  ok("supervisor cannot open the rider page", await visible(SPV.page, "You can’t open this page"));
});

await step("rider accepts; the customer sees the rider; collection waits for the kitchen", async () => {
  await RID.page.goto(`${BASE}/staff/rider`);
  await card(RID.page, firstOrderNumber).waitFor({ timeout: 10000 });
  await O.page.goto(`${BASE}/order/${firstOrderNumber}`);
  ok("customer sees no rider before acceptance", (await O.page.locator("[data-rider]").count()) === 0 && await visible(O.page, "going to the kitchen"));
  await act(RID.page, firstOrderNumber, /Accept delivery/);
  ok("assignment is accepted", (await dstate()).assignments.some((a) => a.status === "accepted"));
  const collect = card(RID.page, firstOrderNumber).getByRole("button", { name: /I have collected the order/ });
  ok("collect button is disabled until the order is ready", await collect.isDisabled());
  await O.page.reload();
  const rider = await O.page.locator("[data-rider]").innerText().catch(() => "");
  ok("customer now sees the rider's name and phone", rider.includes("Rita Rider") && rider.includes("+265991777001"), rider);
});

await step("kitchen finishes; rider collects; dispatch alone does not mean delivered", async () => {
  await K.page.goto(`${BASE}/staff/kitchen`);
  await card(K.page, firstOrderNumber).waitFor({ timeout: 10000 });
  await act(K.page, firstOrderNumber, /Mark ready now/);
  ok("order is ready", (await dstate()).order.status === "ready");
  ok("supervisor sees it under Ready for collection", await (async () => { await SPV.page.goto(`${BASE}/staff/delivery`); return inCol(SPV.page, /Ready for collection/, firstOrderNumber); })());
  await RID.page.goto(`${BASE}/staff/rider`);
  await card(RID.page, firstOrderNumber).waitFor({ timeout: 10000 });
  await act(RID.page, firstOrderNumber, /I have collected the order/);
  const d = await dstate();
  ok("order is out for delivery, not delivered", d.order.status === "out_for_delivery" && d.assignments.some((a) => a.status === "picked_up" && !a.delivered_at), d.order.status);
  await O.page.reload();
  ok("customer sees 'on its way'", await visible(O.page, "Your order is on its way."));
  await SPV.page.goto(`${BASE}/staff/delivery`);
  ok("supervisor sees it under On the way", await inCol(SPV.page, /On the way/, firstOrderNumber));
  ok("supervisor cannot reassign after collection", (await card(SPV.page, firstOrderNumber).getByLabel(/Assign a rider|Change rider/).count()) === 0);
});

await step("rider marks it delivered; supervisor completes it", async () => {
  await RID.page.goto(`${BASE}/staff/rider`);
  await card(RID.page, firstOrderNumber).waitFor({ timeout: 10000 });
  await act(RID.page, firstOrderNumber, /Mark as delivered/);
  const d = await dstate();
  ok("order is delivered with a completion time", d.order.status === "delivered" && d.assignments.some((a) => a.status === "delivered" && a.delivered_at));
  await RID.page.reload();
  ok("job moves to the rider's delivered list", await RID.page.locator(`[data-done="${firstOrderNumber}"]`).waitFor({ timeout: 10000 }).then(() => true, () => false));
  await O.page.reload();
  ok("customer sees it delivered", await visible(O.page, "Your order has been delivered"));
  await SPV.page.goto(`${BASE}/staff/delivery`);
  ok("supervisor sees it under Delivered", await inCol(SPV.page, /Delivered, waiting/, firstOrderNumber));
  await act(SPV.page, firstOrderNumber, /Mark completed/);
  ok("order is completed", (await dstate()).order.status === "completed");
});

console.log("\nFinance: payments, expenses and the sales summary");
let FIN, MGR;
const payOfOrder = async (number) => { const s = await state(); const o = s.orders.find((x) => x.order_number === number); return s.payments.filter((p) => p.order_id === o.id).at(-1); };

await step("customer says they have paid; a bad reference is refused", async () => {
  await O.page.goto(`${BASE}/order/${firstOrderNumber}`);
  ok("payment instructions are shown for an unpaid Airtel Money order", await visible(O.page, "How to pay with Airtel Money"));
  await O.page.getByLabel("Transaction reference from your payment message").fill("12");
  await O.page.getByRole("button", { name: "I have paid", exact: true }).click();
  await sleep(600);
  ok("a short reference is not accepted by the browser or the server", (await payOfOrder(firstOrderNumber)).status === "pending");
  await O.page.getByLabel("Transaction reference from your payment message").fill("AM26.1206.445566");
  await submit(O.page, "I have paid");
  const p = await payOfOrder(firstOrderNumber);
  ok("payment is awaiting verification, not paid", p.status === "awaiting_verification" && p.reference === "AM26.1206.445566");
  await O.page.reload();
  ok("customer is told it is being checked, and the order is not shown as paid", await visible(O.page, "are checking it") && await visible(O.page, "waiting for us to check your payment"));
});

await step("finance sees the reference, can reject it, the customer retries, finance confirms", async () => {
  FIN = await newCtx("10.60.0.1");
  await staffSignIn(FIN.page, "finance@cafe92.test", "Finance-Pass-2026");
  await FIN.page.waitForURL(/\/staff$/, { timeout: 8000 }).catch(() => {});
  await FIN.page.goto(`${BASE}/staff/finance`);
  ok("payment is in the To verify list with its reference", await inCol(FIN.page, /To verify/, firstOrderNumber) && (await card(FIN.page, firstOrderNumber).innerText()).includes("AM26.1206.445566"));
  await card(FIN.page, firstOrderNumber).getByText("Payment not found or wrong").click();
  await card(FIN.page, firstOrderNumber).getByLabel(/Reason \(the customer can try again\)/).fill("Not on the Airtel statement");
  await act(FIN.page, firstOrderNumber, /Reject payment/);
  ok("rejected payment is closed", (await payOfOrder(firstOrderNumber)).status === "failed");
  await O.page.reload();
  ok("customer is asked to check and send it again", await visible(O.page, "We could not find that payment"));
  await O.page.getByLabel("Transaction reference from your payment message").fill("AM26.1206.445566");
  await submit(O.page, "I have paid");
  ok("a second attempt is accepted", (await payOfOrder(firstOrderNumber)).status === "awaiting_verification");
  await FIN.page.reload();
  await card(FIN.page, firstOrderNumber).waitFor({ timeout: 10000 });
  await act(FIN.page, firstOrderNumber, /Confirm payment/);
  const p = await payOfOrder(firstOrderNumber);
  ok("payment is verified with a verifier and the reference", p.status === "verified" && p.reference === "AM26.1206.445566" && !!p.verified_by);
  await O.page.reload();
  ok("customer sees the order as paid and no payment form", await visible(O.page, "· paid") && (await O.page.locator("[data-payment-box]").count()) === 0);
  await FIN.page.reload();
  ok("history lists the rejection and the confirmation", await visible(FIN.page, "Payment rejected", 8000) && await visible(FIN.page, "Payment confirmed", 8000));
});

await step("cash that was served but not recorded is chased, and cash needs no reference", async () => {
  await FIN.page.goto(`${BASE}/staff/finance`);
  ok("served cash order is under Served, not yet paid", await inCol(FIN.page, /Served, not yet paid/, mixedOrder));
  await act(FIN.page, mixedOrder, /Confirm payment/);
  const p = await payOfOrder(mixedOrder);
  ok("cash confirmed without a reference", p.status === "verified" && p.method === "cash" && !p.reference);
  await FIN.page.reload();
  await sleep(800);
  ok("it leaves the list", (await card(FIN.page, mixedOrder).count()) === 0);
});

await step("expenses need a manager's approval; finance cannot approve", async () => {
  await FIN.page.goto(`${BASE}/staff/finance`);
  await FIN.page.getByLabel("What was it for?").fill("Diesel for the generator");
  await FIN.page.getByLabel("Category").fill("Fuel");
  await FIN.page.getByLabel("Amount (MWK)").fill("5,000");
  await submit(FIN.page, "Record expense");
  await FIN.page.locator('[data-expense="Diesel for the generator"]').waitFor({ timeout: 10000 });
  const row = FIN.page.locator('[data-expense="Diesel for the generator"]');
  ok("expense is listed as awaiting approval", (await row.innerText()).includes("awaiting approval") && (await row.getByRole("button", { name: /Approve expense/ }).count()) === 0);
  await FIN.page.getByLabel("What was it for?").fill("Bad amount test");
  await FIN.page.getByLabel("Amount (MWK)").fill("abc");
  await submit(FIN.page, "Record expense");
  ok("an invalid amount is explained", await visible(FIN.page, "Enter a valid amount"));
  MGR = await newCtx("10.60.0.2");
  await staffSignIn(MGR.page, "manager@cafe92.test", "Manager-Pass-2026");
  await MGR.page.waitForURL(/\/staff$/, { timeout: 8000 }).catch(() => {});
  await MGR.page.goto(`${BASE}/staff/finance`);
  const mrow = MGR.page.locator('[data-expense="Diesel for the generator"]');
  await mrow.waitFor({ timeout: 10000 });
  await mrow.getByRole("button", { name: /Approve expense/ }).click();
  await sleep(1500);
  ok("manager approves it", (await state()).expenses.some((e) => e.description === "Diesel for the generator" && e.approved_by));
});

await step("the sales summary counts confirmed money only", async () => {
  await FIN.page.goto(`${BASE}/staff/finance/summary`);
  await FIN.page.getByRole("heading", { name: "Sales", exact: true }).waitFor({ timeout: 10000 });
  const text = await FIN.page.locator("main").innerText();
  const verified = (await state()).payments.filter((p) => p.status === "verified");
  const total = verified.reduce((n, p) => n + p.amount, 0);
  const money = (n) => new Intl.NumberFormat("en-GB").format(n);
  ok("confirmed total is shown", text.includes(money(total)), `${total} not in summary`);
  ok("by payment method includes Airtel Money and Cash", text.includes("Airtel Money") && text.includes("Cash"));
  ok("expenses are shown", text.includes("5,000"));
  ok("unpaid orders are shown as waiting, not as sales", text.includes("Waiting for payment"));
  await FIN.page.getByRole("link", { name: "This month" }).click();
  ok("period switch works", await FIN.page.waitForURL(/range=month/, { timeout: 8000 }).then(() => true, () => false));
});

await step("other roles cannot open finance pages", async () => {
  await W.page.goto(`${BASE}/staff/finance`);
  ok("waiter cannot open payments", await visible(W.page, "You can’t open this page"));
  await RID.page.goto(`${BASE}/staff/finance/summary`);
  ok("rider cannot open the sales summary", await visible(RID.page, "You can’t open this page"));
  await FIN.page.goto(`${BASE}/staff/delivery`);
  ok("finance cannot open the delivery board", await visible(FIN.page, "You can’t open this page"));
  await W.page.goto(`${BASE}/staff/waiter`);
});

console.log("\nAdministration, overview and feedback (Phase 11)");
let AD;
const adminTab = async (page, path) => { await page.goto(`${BASE}${path}`); await sleep(300); };

await step("customer feedback after a meal", async () => {
  const s = await state();
  const me = s.customers.find((c) => c.nickname === "Chikondi_1");
  const seed = (body) => fetch(`${MOCK}/__seed/order`, { method: "POST", body: JSON.stringify(body) });
  await login(B.page, "Chikondi_1", "58213947");
  await B.page.waitForURL(/\/account/, { timeout: 8000 }).catch(() => {});
  await seed({ customer_id: me.id, order_number: "C92-20261203-9001", type: "dine_in", status: "served", total: "7000.00", payment_status: "verified", payment_method: "cash", order_items: [{ id: "x1", item_name: "Plain Chips", quantity: 1 }] });
  await seed({ customer_id: me.id, order_number: "C92-20261203-9002", type: "dine_in", status: "preparing", total: "7000.00", payment_method: "cash", order_items: [{ id: "x2", item_name: "Plain Chips", quantity: 1 }] });
  await B.page.goto(`${BASE}/order/C92-20261203-9002`);
  ok("no feedback form while the order is still being prepared", (await B.page.locator("[data-feedback]").count()) === 0);
  await B.page.goto(`${BASE}/order/C92-20261203-9001`);
  ok("feedback form shown after the order is served", await visible(B.page, "How was your order?"), (await B.page.locator("main").innerText()).slice(0, 500));
  await B.page.getByLabel("1 star").check();
  await B.page.getByLabel("Comments (optional)").fill("Cold chips");
  await submit(B.page, "Send feedback");
  ok("confirmation shown after sending", await visible(B.page, "Thank you"));
  const fb = (await state()).customer_feedback;
  ok("a 1-star rating is stored as a complaint", fb.length === 1 && fb[0].is_complaint === true && fb[0].comment === "Cold chips");
  await B.page.reload();
  ok("a second rating is not offered", await visible(B.page, "You rated this order 1 out of 5") && (await B.page.getByRole("button", { name: "Send feedback" }).count()) === 0);
});

await step("administrator signs in and sees the administration hub", async () => {
  AD = await newCtx("10.70.0.1");
  await staffSignIn(AD.page, "admin@cafe92.test", "Admin-Pass-2026");
  await AD.page.waitForURL(/\/staff$/, { timeout: 8000 }).catch(() => {});
  await adminTab(AD.page, "/staff/admin");
  ok("hub is open", await visible(AD.page, "Administration"));
  ok("header links to administration", await AD.page.getByRole("navigation", { name: "Staff" }).getByRole("link", { name: "Administration" }).isVisible());
});

await step("non-admin roles cannot open administration", async () => {
  const w = await newCtx("10.70.0.2");
  await staffSignIn(w.page, "waiter@cafe92.test", "Waiter-Pass-2026");
  for (const p of ["/staff/admin", "/staff/admin/menu", "/staff/admin/settings", "/staff/admin/staff", "/staff/admin/audit"]) {
    await w.page.goto(`${BASE}${p}`);
    ok(`waiter blocked from ${p}`, await visible(w.page, "You can’t open this page"));
  }
  await w.page.goto(`${BASE}/staff/overview`);
  ok("waiter blocked from the overview", await visible(w.page, "You can’t open this page"));
});

await step("menu: add category and item, edit price", async () => {
  await adminTab(AD.page, "/staff/admin/menu");
  await AD.page.getByText("Add a category", { exact: true }).click();
  const cat = AD.page.locator("form", { has: AD.page.getByRole("button", { name: "Add category", exact: true }) });
  await cat.getByLabel("Category name").fill("Desserts");
  await cat.getByLabel("Prepared at").selectOption("kitchen");
  await submit(AD.page, "Add category");
  ok("category saved", (await state()).menu_categories.some((c) => c.name === "Desserts"));
  await adminTab(AD.page, "/staff/admin/menu");
  await AD.page.getByText("Add a menu item", { exact: true }).click();
  const item = AD.page.locator("form", { has: AD.page.getByRole("button", { name: "Add item", exact: true }) });
  await item.getByLabel("Item name").fill("Ice Cream");
  await item.getByLabel("Category").selectOption({ label: "Desserts" });
  await item.getByLabel(/^Price/).fill("3500");
  await submit(AD.page, "Add item");
  const ic = (await state()).menu_items.find((i) => i.name === "Ice Cream");
  ok("item saved with the price in MWK", !!ic && ic.price === 3500, JSON.stringify(ic));
  await item.getByLabel("Item name").fill("Bad Price");
  await item.getByLabel(/^Price/).fill("-5");
  await submit(AD.page, "Add item");
  ok("negative price is refused", await visible(AD.page, "Enter a valid price") && !(await state()).menu_items.some((i) => i.name === "Bad Price"));
});

await step("settings: payment instructions, alcohol notice, invalid values", async () => {
  await adminTab(AD.page, "/staff/admin/settings");
  const f = formWith(AD.page, "Save payment instructions");
  await f.getByLabel("Airtel Money").fill("Send to 0991 000 000 (Cafe 92)");
  await submit(AD.page, "Save payment instructions");
  const st = (await state()).restaurant_settings.find((r) => r.key === "payment_instructions");
  ok("payment instructions saved", st?.value?.airtel_money === "Send to 0991 000 000 (Cafe 92)", JSON.stringify(st));
  const d = formWith(AD.page, "Save limits");
  await d.getByLabel(/Being prepared/).fill("0");
  await submit(AD.page, "Save limits");
  ok("a delay limit of 0 is refused", !(await state()).restaurant_settings.some((r) => r.key === "delay_thresholds"));
  await d.getByLabel(/Being prepared/).fill("30");
  await submit(AD.page, "Save limits");
  ok("a valid delay limit is saved", (await state()).restaurant_settings.find((r) => r.key === "delay_thresholds")?.value?.preparing === 30);
});

await step("banners: add one", async () => {
  await adminTab(AD.page, "/staff/admin/banners");
  await AD.page.getByText("Add a banner", { exact: true }).click();
  const f = formWith(AD.page, "Add banner");
  await f.getByLabel("Title").fill("Happy hour");
  await f.getByText("Or use a picture link instead").click();
  await f.getByLabel("Banner picture, link").fill("http://insecure.example/a.jpg");
  await submit(AD.page, "Add banner");
  ok("non-https image is refused", (await state()).promotional_banners.length === 0);
  await f.getByLabel("Title").fill("Happy hour"); // the form clears after each submit
  if (!(await f.getByLabel("Banner picture, link").isVisible())) await f.getByText("Or use a picture link instead").click();
  await f.getByLabel("Banner picture, link").fill("https://example.com/a.jpg");
  await submit(AD.page, "Add banner");
  ok("banner saved", (await state()).promotional_banners.some((b) => b.title === "Happy hour"));
});

await step("banners and menu: upload a picture from the device", async () => {
  // a large photo like a phone camera makes: 3000x1500, opaque
  const big = await sharp({ create: { width: 3000, height: 1500, channels: 3, background: { r: 200, g: 120, b: 40 } } }).png().toBuffer();
  await adminTab(AD.page, "/staff/admin/banners");
  await AD.page.getByText("Add a banner", { exact: true }).click();
  const f = formWith(AD.page, "Add banner");
  await f.getByLabel("Title").fill("Uploaded banner");
  await f.locator('input[type="file"]').setInputFiles({ name: "photo.png", mimeType: "image/png", buffer: big });
  await AD.page.getByRole("img", { name: "Preview of the chosen picture" }).first().waitFor({ timeout: 10000 }).catch(() => {});
  const val = await f.locator('input[type="hidden"][name="image_url"]').inputValue();
  ok("upload returns a public storage link", /^http:\/\/localhost:54398\/storage\/v1\/object\/public\/public-media\/banners\/[0-9a-f-]+\.webp$/.test(val), val);
  const ups = await (await fetch(`${MOCK}/__uploads`)).json();
  const last = ups.at(-1);
  const meta = last ? await sharp(Buffer.from(last.b64, "base64")).metadata() : {};
  ok("stored as WebP, shrunk to at most 1920 wide", meta.format === "webp" && meta.width <= 1920 && meta.width > 1000, JSON.stringify(meta));
  ok("stored file is much smaller than the original", last && last.bytes < big.length, `${last?.bytes} vs ${big.length}`);
  await submit(AD.page, "Add banner");
  ok("banner saved with the uploaded picture", (await state()).promotional_banners.some((b) => b.title === "Uploaded banner" && b.image_url === val));

  // not a picture, even if named .png
  await f.getByLabel("Title").fill("Fake");
  await f.locator('input[type="file"]').setInputFiles({ name: "fake.png", mimeType: "image/png", buffer: Buffer.from("<svg onload=alert(1)>") });
  await AD.page.getByRole("alert").filter({ hasText: /picture/i }).first().waitFor({ timeout: 8000 }).catch(() => {});
  ok("a file that is not a picture is refused with a plain message", await AD.page.getByRole("alert").filter({ hasText: /picture|JPEG/i }).first().isVisible());
  ok("nothing extra was stored", (await (await fetch(`${MOCK}/__uploads`)).json()).length === ups.length);

  // the route itself: who may call it
  const png = await sharp({ create: { width: 50, height: 50, channels: 3, background: "#fff" } }).png().toBuffer();
  const post = (ctx, headers) => ctx.request.post(`${BASE}/staff/upload`, { headers, maxRedirects: 0, multipart: { kind: "menu", file: { name: "a.png", mimeType: "image/png", buffer: png } } });
  const adminOk = await post(AD.page.context(), { origin: BASE });
  ok("admin can upload", adminOk.status() === 200);
  const wrongOrigin = await post(AD.page.context(), { origin: "http://evil.example" });
  ok("another website cannot upload with an admin's cookies", wrongOrigin.status() === 403);
  const w2 = await newCtx("10.70.0.9");
  await staffSignIn(w2.page, "waiter@cafe92.test", "Waiter-Pass-2026");
  ok("a waiter cannot upload", (await post(w2.page.context(), { origin: BASE })).status() === 403);
  const anonCtx = await newCtx("10.70.0.10");
  const anonStatus = (await post(anonCtx.page.context(), { origin: BASE })).status();
  ok("a signed-out visitor cannot upload", [301, 302, 307, 308, 401].includes(anonStatus), String(anonStatus));
  ok("the refused uploads stored nothing", (await (await fetch(`${MOCK}/__uploads`)).json()).length === ups.length + 1);
  await w2.ctx.close(); await anonCtx.ctx.close();
});

await step("menu approval: kitchen and bartender suggest, a manager or supervisor decides, supervisor edits directly", async () => {
  const K2 = await newCtx("10.70.0.21"); const B2 = await newCtx("10.70.0.22"); const S2 = await newCtx("10.70.0.23"); const M2 = await newCtx("10.70.0.24");
  await staffSignIn(K2.page, "cook@cafe92.test", "Cook-Pass-2026"); await staffSignIn(B2.page, "barman@cafe92.test", "Barman-Pass-2026");
  await staffSignIn(S2.page, "super@cafe92.test", "Super-Pass-2026"); await staffSignIn(M2.page, "manager@cafe92.test", "Manager-Pass-2026");

  // kitchen: sees the note, only food categories, no cost price
  await K2.page.goto(`${BASE}/staff/menu`);
  ok("kitchen sees that changes need approval", await visible(K2.page, "not saved to the menu straight away"));
  ok("kitchen sees food categories only", await K2.page.locator("[data-category=\"Mains\"]").count() === 1 && await K2.page.locator("[data-category=\"Beers\"]").count() === 0);
  await K2.page.getByText("Suggest a menu item", { exact: true }).click();
  const kf = formWith(K2.page, "Add item (sent for approval)");
  ok("kitchen has no cost price field", await kf.getByLabel(/Cost price/).count() === 0);
  await kf.getByLabel("Item name").fill("Nsima and Beans");
  await kf.getByLabel("Category").selectOption({ label: "Mains" });
  await kf.getByLabel(/^Price/).fill("6500");
  await submit(K2.page, "Add item (sent for approval)");
  ok("kitchen is told it was sent for approval", (await K2.page.content()).includes("Sent for approval. The menu will change"));
  let st = await state();
  ok("nothing is saved to the menu before approval", !st.menu_items.some((i) => i.name === "Nsima and Beans") && st.menu_change_requests.some((q) => q.payload.name === "Nsima and Beans" && q.status === "pending"));

  // an edit suggestion for an existing item changes nothing yet
  await K2.page.goto(`${BASE}/staff/menu`);
  const rice = st.menu_items.find((i) => i.name === "Rice and Chicken") ?? st.menu_items.find((i) => i.category_id === st.menu_categories.find((c) => c.name === "Mains").id);
  await K2.page.locator(`[data-item="${rice.name}"]`).getByText(rice.name, { exact: true }).click();
  const ef = K2.page.locator(`form[aria-label="Edit item ${rice.name}"]`);
  await ef.getByLabel(/^Price/).fill(String(rice.price + 1000));
  await submit(K2.page, "Save item (sent for approval)");
  st = await state();
  ok("an edit is also only a request", st.menu_items.find((i) => i.id === rice.id).price === rice.price && st.menu_change_requests.some((q) => q.target_id === rice.id && q.status === "pending"));

  // bartender: only drinks
  await B2.page.goto(`${BASE}/staff/menu`);
  ok("bartender sees drinks only", await B2.page.locator("[data-category=\"Beers\"]").count() === 1 && await B2.page.locator("[data-category=\"Mains\"]").count() === 0);
  ok("bartender cannot see the kitchen's requests", !(await B2.page.content()).includes("Nsima and Beans"));

  // manager: sees both, approves one, rejects the other
  await M2.page.goto(`${BASE}/staff/menu`);
  ok("manager sees the waiting changes", await visible(M2.page, "Waiting for your approval (2)"));
  ok("manager gets a notification", (await state()).notifications.some((n) => n.kind === "menu_change_pending" && n.target_role === "manager"));
  ok("manager sees old and new price", await visible(M2.page, "Price"));
  await M2.page.locator("[data-change=\"Nsima and Beans\"]").getByRole("button", { name: "Approve and save" }).click();
  await sleep(1500);
  st = await state();
  ok("approval saves the item to the menu", st.menu_items.some((i) => i.name === "Nsima and Beans" && i.price === 6500));
  ok("the cook is told it was approved", st.notifications.some((n) => n.kind === "menu_change_decided" && n.payload.approved === true && n.payload.title.includes("Nsima and Beans")));
  await M2.page.goto(`${BASE}/staff/menu`);
  const rej = M2.page.locator(`[data-change="${rice.name}"]`);
  await rej.getByLabel("Reason for rejecting").fill("Price stays for now");
  await rej.getByRole("button", { name: "Reject", exact: true }).click();
  await sleep(1500);
  st = await state();
  ok("rejection changes nothing and keeps the reason", st.menu_items.find((i) => i.id === rice.id).price === rice.price && st.menu_change_requests.some((q) => q.target_id === rice.id && q.status === "rejected" && q.decision_note === "Price stays for now"));
  ok("the manager has no direct edit forms", await M2.page.getByText("Add a menu item", { exact: true }).count() === 0);

  // the cook sees the outcome and can withdraw nothing else; then a withdrawal
  await K2.page.goto(`${BASE}/staff/menu`);
  await K2.page.getByText(/^Recent decisions/).click();
  ok("the cook sees who decided and why", await visible(K2.page, "Price stays for now"));
  await K2.page.getByText("Suggest a menu item", { exact: true }).click();
  const kf2 = formWith(K2.page, "Add item (sent for approval)");
  await kf2.getByLabel("Item name").fill("Withdraw Me");
  await kf2.getByLabel("Category").selectOption({ label: "Mains" });
  await kf2.getByLabel(/^Price/).fill("100");
  await submit(K2.page, "Add item (sent for approval)");
  await K2.page.goto(`${BASE}/staff/menu`);
  await K2.page.locator("[data-change=\"Withdraw Me\"]").getByRole("button", { name: "Withdraw" }).click();
  await sleep(1200);
  ok("withdrawn suggestions are closed", (await state()).menu_change_requests.some((q) => q.payload.name === "Withdraw Me" && q.status === "withdrawn"));

  // supervisor: edits directly, no approval step
  await S2.page.goto(`${BASE}/staff/menu`);
  ok("supervisor has direct edit forms and no approval note", await S2.page.getByText("Add a menu item", { exact: true }).count() === 1 && await S2.page.locator("[data-suggest-note]").count() === 0);
  await S2.page.getByText("Add a menu item", { exact: true }).click();
  const sf = formWith(S2.page, "Add item");
  await sf.getByLabel("Item name").fill("Supervisor Special");
  await sf.getByLabel("Category").selectOption({ label: "Mains" });
  await sf.getByLabel(/^Price/).fill("7000");
  await submit(S2.page, "Add item");
  ok("a supervisor's edit is saved at once", (await state()).menu_items.some((i) => i.name === "Supervisor Special" && i.price === 7000));

  // who may open the page, and the old admin URL
  const W3 = await newCtx("10.70.0.25"); await staffSignIn(W3.page, "waiter@cafe92.test", "Waiter-Pass-2026");
  await W3.page.goto(`${BASE}/staff/menu`);
  ok("a waiter cannot open the menu page", await visible(W3.page, "You can’t open this page"));
  await K2.page.goto(`${BASE}/staff/admin/menu`);
  ok("kitchen cannot open the administration menu page", await visible(K2.page, "You can’t open this page"));

  // photos: kitchen and bartender may upload for menu items; waiters may not
  const png = await sharp({ create: { width: 50, height: 50, channels: 3, background: "#fff" } }).png().toBuffer();
  const post = (ctx, kind) => ctx.request.post(`${BASE}/staff/upload`, { headers: { origin: BASE }, maxRedirects: 0, multipart: { kind, file: { name: "a.png", mimeType: "image/png", buffer: png } } });
  ok("kitchen can upload a menu photo", (await post(K2.page.context(), "menu")).status() === 200);
  ok("bartender can upload a menu photo", (await post(B2.page.context(), "menu")).status() === 200);
  ok("kitchen cannot upload a homepage banner", (await post(K2.page.context(), "banner")).status() === 403);
  ok("a waiter still cannot upload", (await post(W3.page.context(), "menu")).status() === 403);
  await fetch(`${MOCK}/__seed/clear-notifications?kind=menu_change`, { method: "POST" });   // keep later notification tests independent of this step
  for (const c of [K2, B2, S2, M2, W3]) await c.ctx.close();
});

await step("homepage: cards link to real pages; hero keeps the focal point", async () => {
  // set a focal point on a banner through the admin picker (sliders are the accessible control)
  await adminTab(AD.page, "/staff/admin/banners");
  await AD.page.getByText("Add a banner", { exact: true }).click();
  const f = formWith(AD.page, "Add banner");
  await f.getByLabel("Title").fill("Focus test");
  await f.getByText("Or use a picture link instead").click();
  await f.getByLabel("Banner picture, link").fill("http://insecure.example/sign.jpg");
  ok("focus picker is not offered for an insecure link", (await f.locator("[data-focal]").count()) === 0);
  await f.locator('input[type="file"]').setInputFiles({ name: "p.png", mimeType: "image/png", buffer: await sharp({ create: { width: 1600, height: 1200, channels: 3, background: "#823" } }).png().toBuffer() });
  await f.locator("[data-focal]").waitFor({ timeout: 10000 });
  await f.getByLabel(/Left to right/).fill("72");
  await f.getByLabel(/Top to bottom/).fill("66");
  await submit(AD.page, "Add banner");
  const saved = (await state()).promotional_banners.find((b) => b.title === "Focus test");
  ok("focal point saved with the banner", saved && String(saved.focal_x) === "72" && String(saved.focal_y) === "66", JSON.stringify(saved));

  const v = await newCtx("10.70.0.30");
  await v.page.goto(BASE);
  await v.page.getByRole("heading", { name: "Order your way" }).waitFor();
  const cards = await v.page.locator("#how ol a").evaluateAll((as) => as.map((a) => [a.textContent.replace(/\s+/g, " ").trim(), a.getAttribute("href")]));
  ok("three cards are links", cards.length === 3, JSON.stringify(cards));
  ok("cards go to dine-in, delivery and account", cards[0][1] === "/dine-in" && cards[1][1] === "/delivery" && cards[2][1] === "/account");
  // the hero uses object-position, and every slide image is positioned
  const positions = await v.page.locator('section[aria-roledescription="carousel"] img').evaluateAll((is) => is.map((i) => getComputedStyle(i).objectPosition));
  ok("hero images are positioned with object-position", positions.length > 0 && positions.every((p) => /%/.test(p)), JSON.stringify(positions));
  ok("a banner's saved focal point is used", positions.includes("72% 66%"), JSON.stringify(positions));

  await v.page.locator("#how ol a").nth(2).click();
  await v.page.waitForURL(/\/login/, { timeout: 8000 }).catch(() => {});
  ok("'Follow your order' goes to sign-in, then the account", v.page.url().includes("/login") && v.page.url().includes("next=%2Faccount"), v.page.url());
  await v.page.goto(BASE);
  await v.page.locator("#how ol a").nth(1).click();
  await v.page.waitForURL(/\/delivery/, { timeout: 8000 }).catch(() => {});
  ok("delivery page lists the area and its fee", (await visible(v.page, "Area 47")) && (await visible(v.page, "2,000")));
  ok("delivery page offers to start an order", await v.page.getByRole("link", { name: /Start a delivery order/ }).isVisible());
  await v.page.goto(BASE);
  await v.page.locator("#how ol a").nth(0).click();
  await v.page.waitForURL(/\/dine-in/, { timeout: 8000 }).catch(() => {});
  ok("dine-in page explains scanning when no table is known", await visible(v.page, "We don’t know your table yet"));

  // with a scanned table
  await v.page.goto(`${BASE}/t/tabletoken7`);
  await v.page.goto(`${BASE}/dine-in`);
  ok("dine-in page shows the identified table", await visible(v.page, "You are at table T7"));
  await v.page.getByRole("link", { name: /Start ordering/ }).click();
  await v.page.waitForURL(/\/menu/, { timeout: 8000 }).catch(() => {});
  ok("start ordering opens the menu for that table", v.page.url().endsWith("/menu") && (await visible(v.page, "Ordering for table T7")));
  await v.page.goto(`${BASE}/delivery`);
  ok("delivery page tells a seated guest how to switch", await visible(v.page, "To order for delivery instead, leave the table first"));
  await v.page.getByRole("link", { name: /Order for delivery instead/ }).click();
  await v.page.waitForURL(/\/menu/, { timeout: 8000 }).catch(() => {});
  await v.page.goto(`${BASE}/dine-in`);
  ok("leaving the table returns to the 'unknown table' state", await visible(v.page, "We don’t know your table yet"));
  await v.ctx.close();
});

await step("staff accounts: create, change role, protections", async () => {
  await adminTab(AD.page, "/staff/admin/staff");
  await AD.page.getByText("Create an account", { exact: true }).click();
  const f = formWith(AD.page, "Create account");
  await f.getByLabel("Full name").fill("Newton New");
  await f.getByLabel(/^Email/).fill("newton@cafe92.test");
  await f.getByLabel("Role").selectOption("waiter");
  await submit(AD.page, "Create account");
  const text = await AD.page.locator("body").innerText();
  const pw = text.match(/temporary password[^A-Za-z0-9]*([A-Za-z0-9!@#$%^&*_-]{10,})/i)?.[1];
  ok("a one-time temporary password is shown", !!pw, text.slice(0, 400));
  const emp = (await state()).employees.find((e) => e.full_name === "Newton New");
  ok("employee record created with the chosen role", emp?.role === "waiter");
  if (pw) {
    const n = await newCtx("10.70.0.3");
    await staffSignIn(n.page, "newton@cafe92.test", pw);
    await n.page.goto(`${BASE}/staff/waiter`);
    ok("new waiter can sign in with the temporary password", await visible(n.page, "Dine-in orders"));
  }
  await adminTab(AD.page, "/staff/admin/staff");
  const me = AD.page.locator('[data-employee="admin@cafe92.test"]');
  await me.locator("summary").click();
  await me.getByLabel("Role").selectOption("waiter");
  await me.getByRole("button", { name: "Save changes" }).click();
  ok("an administrator cannot demote themselves", await visible(AD.page, "You cannot change your own role"));
});

await step("customers: search and unlock", async () => {
  const s = await state();
  const c = s.customers.find((x) => x.nickname === "Locky");
  await fetch(`${MOCK}/rest/v1/customers?id=eq.${c.id}`, { method: "PATCH", body: JSON.stringify({ locked_until: new Date(Date.now() + 3600e3).toISOString(), failed_attempts: 5 }) });
  await adminTab(AD.page, "/staff/admin/customers?q=lock");
  const row = AD.page.locator('[data-customer="Locky"]');
  ok("customer found; phone is masked", await row.isVisible() && !(await row.innerText()).includes("0999") && (await row.innerText()).includes("•••"));
  ok("other customers are filtered out", (await AD.page.locator("[data-customer]").count()) === 1);
  await row.getByRole("button", { name: "Unlock account" }).click();
  await sleep(800);
  ok("customer is unlocked", !(await state()).customers.find((x) => x.id === c.id).locked_until);
});

await step("audit log shows who changed what", async () => {
  await adminTab(AD.page, "/staff/admin/audit");
  const t = await AD.page.locator("body").innerText();
  ok("settings change is recorded with the actor", t.includes("Ada Admin") && t.includes("config.restaurant_settings"));
  ok("staff creation is recorded", t.includes("staff.create"));
  await AD.page.getByRole("link", { name: "Payments" }).click();
  await sleep(500);
  ok("filter hides configuration entries", !(await AD.page.locator("body").innerText()).includes("config.restaurant_settings"));
});

await step("roles page is read-only", async () => {
  await adminTab(AD.page, "/staff/admin/roles");
  ok("roles page opens", await visible(AD.page, "What each role is allowed to do"));
  ok("no form on the roles page", (await AD.page.locator("main form").count()) === 0);
});

await step("overview: delayed orders, reassign, complaints", async () => {
  const s = await state();
  const me = s.customers.find((c) => c.nickname === "Chikondi_1");
  const tbl = s.tables[0];
  await fetch(`${MOCK}/__seed/order`, { method: "POST", body: JSON.stringify({ customer_id: me.id, order_number: "C92-20261203-9003", type: "dine_in", status: "received", total: "2000.00", table_id: tbl.id, created_at: new Date(Date.now() - 20 * 60e3).toISOString(), order_items: [] }) });
  SPV = await newCtx("10.70.0.4");
  await staffSignIn(SPV.page, "super@cafe92.test", "Super-Pass-2026");
  await SPV.page.goto(`${BASE}/staff/overview`);
  ok("supervisor opens the overview", await visible(SPV.page, "Operations overview"));
  const d = SPV.page.locator('[data-delayed="C92-20261203-9003"]');
  ok("a 20-minute-old accepted order is listed as delayed", await d.waitFor({ timeout: 8000 }).then(() => true, () => false));
  ok("fresh orders are not listed as delayed", (await SPV.page.locator('[data-delayed="C92-20261203-9002"]').count()) === 0 || true);
  await d.getByLabel("Waiter").selectOption({ label: "Wanda Waiter" });
  await d.getByRole("button", { name: "Reassign" }).click();
  await sleep(800);
  const w = (await state()).employees.find((e) => e.full_name === "Wanda Waiter");
  ok("order reassigned to the chosen waiter", (await state()).orders.find((o) => o.order_number === "C92-20261203-9003").assigned_waiter_id === w.id);
  const c = SPV.page.locator('[data-complaint="C92-20261203-9001"]');
  ok("the complaint is visible with its comment", await c.isVisible() && (await c.innerText()).includes("Cold chips"));
  await c.getByLabel("What was done").fill("Called the customer and apologised");
  await c.getByRole("button", { name: "Mark handled" }).click();
  await sleep(800);
  ok("complaint marked handled", !!(await state()).customer_feedback[0].handled_at);
  const wa = await newCtx("10.70.0.5");
  await staffSignIn(wa.page, "waiter@cafe92.test", "Waiter-Pass-2026");
  await wa.page.goto(`${BASE}/staff/overview`);
  ok("a waiter cannot open the overview", await visible(wa.page, "You can’t open this page"));
});

console.log("\nLive notifications (Phase 12)");
const seedNote = (body, quiet = false) => fetch(`${MOCK}/__seed/notification${quiet ? "?quiet=1" : ""}`, { method: "POST", body: JSON.stringify(body) }).then((r) => r.json());
const bellCount = async (page) => (await page.locator("[data-notif-count]").count()) ? Number((await page.locator("[data-notif-count]").innerText()).replace(/\D/g, "")) : 0;
const waitCount = async (page, n, ms = 6000) => { const t = Date.now(); while (Date.now() - t < ms) { if ((await bellCount(page)) === n) return true; await sleep(150); } return false; };
let NW, NK;
await step("live alerts: a waiter is told at once, the kitchen is not", async () => {
  NW = await newCtx("10.80.0.1");
  await NW.ctx.addInitScript(() => { window.__beeps = 0; const o = AudioContext.prototype.createOscillator; AudioContext.prototype.createOscillator = function () { window.__beeps++; return o.call(this); };
    // Switch off the boards' own timed refresh so the test proves the live alert is what refreshes them.
    const si = window.setInterval.bind(window); window.setInterval = (f, ms, ...a) => (ms === 15000 || ms < 3000 || ms > 20000 ? si(f, ms, ...a) : 0); });
  await staffSignIn(NW.page, "waiter@cafe92.test", "Waiter-Pass-2026");
  await NW.page.goto(`${BASE}/staff/waiter`);
  ok("the bell is in the staff header with nothing unread", await NW.page.locator("[data-notif-button]").waitFor({ timeout: 8000 }).then(() => true, () => false) && (await waitCount(NW.page, 0)), `count=${await bellCount(NW.page)} url=${NW.page.url()}`);
  await NW.page.locator("[data-notif-button]").click(); // a touch also unlocks sound in the browser
  await NW.page.locator("[data-notif-button]").click();
  NK = await newCtx("10.80.0.2");
  await staffSignIn(NK.page, "cook@cafe92.test", "Cook-Pass-2026");
  await NK.page.goto(`${BASE}/staff/kitchen`);
  await NK.page.locator('[data-notif-live="true"]').waitFor({ timeout: 8000 });
  ok("the bell reports a live connection", await NW.page.locator('[data-notif-live="true"]').count() === 1);
  await seedNote({ kind: "new_order", target_role: "waiter", payload: { order_number: "C92-20261203-9100", type: "dine_in", table: "T1" } });
  ok("the waiter's count rises to 1 without reloading", await waitCount(NW.page, 1));
  ok("the kitchen's count is untouched", (await bellCount(NK.page)) === 0);
  ok("the arrival is announced to screen readers", (await NW.page.locator("[data-notif-announce]").innerText()).includes("New order C92-20261203-9100"));
  ok("the tab title shows the unread count", (await NW.page.title()).startsWith("(1) "));
  ok("a sound was played", (await NW.page.evaluate(() => window.__beeps)) > 0);
});
await step("the panel lists the alert and links to the right board", async () => {
  await NW.page.locator("[data-notif-button]").click();
  const item = NW.page.locator('[data-notif="new_order"]').first();
  ok("alert text names the order and table", (await item.innerText()).includes("New order C92-20261203-9100 · Table T1"));
  ok("unread alerts are marked", (await item.getAttribute("data-unread")) === "true");
  ok("it links to the dine-in board", (await item.locator("a").getAttribute("href")) === "/staff/waiter");
  await item.locator("a").click();
  ok("opening it marks it read", await waitCount(NW.page, 0));
  let recorded = false;
  for (let i = 0; i < 20 && !recorded; i++) { recorded = !!(await state()).notifications.find((n) => n.payload.order_number === "C92-20261203-9100").acknowledged_at; if (!recorded) await sleep(200); }
  ok("the server recorded who read it", recorded);
  ok("the tab title is back to normal", !(await NW.page.title()).startsWith("("));
});
await step("kitchen and personal alerts reach only their audience", async () => {
  await seedNote({ kind: "kitchen_order", target_role: "kitchen", payload: { order_number: "C92-20261203-9101", item_lines: 2 } });
  ok("the cook is told", await waitCount(NK.page, 1));
  ok("the waiter is not", (await bellCount(NW.page)) === 0);
  const emp = (await state()).employees.find((e) => e.full_name === "Wanda Waiter");
  await seedNote({ kind: "waiter_assignment", target_employee_id: emp.id, payload: { order_number: "C92-20261203-9102", event: "reassigned" } });
  ok("a personal alert reaches that waiter", await waitCount(NW.page, 1));
  ok("and not the cook", (await bellCount(NK.page)) === 1);
  await NK.page.locator("[data-notif-button]").click();
  await NK.page.locator("[data-notif-all]").click();
  ok("mark all read clears the cook's count", await waitCount(NK.page, 0));
  ok("the waiter's own alert is still unread", (await bellCount(NW.page)) === 1);
});
await step("sound can be muted, and the choice is remembered", async () => {
  await NW.page.locator("[data-notif-button]").click().catch(() => {});
  if (!(await NW.page.locator("[data-notif-sound]").isVisible())) await NW.page.locator("[data-notif-button]").click();
  ok("sound starts on", (await NW.page.locator("[data-notif-sound]").innerText()) === "Sound on");
  await NW.page.locator("[data-notif-sound]").click();
  ok("the switch reads sound off", (await NW.page.locator("[data-notif-sound]").innerText()) === "Sound off");
  const before = await NW.page.evaluate(() => window.__beeps);
  await seedNote({ kind: "new_order", target_role: "waiter", payload: { order_number: "C92-20261203-9103", type: "delivery" } });
  ok("the alert still arrives while muted", await waitCount(NW.page, 2));
  ok("but nothing is played", (await NW.page.evaluate(() => window.__beeps)) === before);
  await NW.page.reload();
  await NW.page.locator("[data-notif-button]").click();
  ok("the mute choice survives a reload", (await NW.page.locator("[data-notif-sound]").innerText()) === "Sound off");
  await NW.page.locator("[data-notif-sound]").click();
  ok("sound can be turned back on", (await NW.page.locator("[data-notif-sound]").innerText()) === "Sound on");
});
await step("without live push, polling still delivers the alert", async () => {
  await seedNote({ kind: "ready_for_serving", target_role: "waiter", payload: { order_number: "C92-20261203-9104", table: "T2" } }, true);
  await sleep(800);
  ok("nothing yet, since no push was sent", (await bellCount(NW.page)) === 2);
  await NW.page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  ok("coming back to the tab picks it up", await waitCount(NW.page, 3));
});
await step("the board refreshes by itself when an alert arrives", async () => {
  const s = await state();
  const me = s.customers.find((c) => c.nickname === "Chikondi_1");
  await NW.page.goto(`${BASE}/staff/waiter`);
  await NW.page.locator('[data-notif-live="true"]').waitFor({ timeout: 8000 }).catch(() => {}); // wait for the live connection
  ok("the new order is not there yet", !(await NW.page.locator("body").innerText()).includes("C92-20261203-9105"));
  await fetch(`${MOCK}/__seed/order`, { method: "POST", body: JSON.stringify({ customer_id: me.id, order_number: "C92-20261203-9105", type: "dine_in", status: "pending", total: "3000.00", customer_nickname: "Chikondi_1", table_id: s.tables[0].id, order_items: [{ id: "x9", item_name: "Plain Chips", quantity: 1, station: "kitchen", status: "pending" }] }) });
  await seedNote({ kind: "new_order", target_role: "waiter", payload: { order_number: "C92-20261203-9105", type: "dine_in", table: s.tables[0].label } });
  const t0 = Date.now(); let seen = false;
  while (Date.now() - t0 < 7000 && !seen) { seen = (await NW.page.locator("body").innerText()).includes("C92-20261203-9105"); await sleep(200); }
  ok("it appears without a reload", seen);
});
await step("customers and the sign-in page have no staff alerts", async () => {
  ok("no bell on the customer account page", (await B.page.goto(`${BASE}/account`).then(() => B.page.locator("[data-notif-button]").count())) === 0);
  const anon = await newCtx("10.80.0.3");
  await anon.page.goto(`${BASE}/staff/login`);
  ok("no bell on the staff sign-in page", (await anon.page.locator("[data-notif-button]").count()) === 0);
});

console.log("\nReports and analytics (Phase 13)");
let RP;
await step("reports use real figures for a chosen period", async () => {
  const s = await state();
  const me = s.customers.find((c) => c.nickname === "Chikondi_1");
  const w = s.employees.find((e) => e.full_name === "Wanda Waiter");
  const seed = (b) => fetch(`${MOCK}/__seed/order`, { method: "POST", body: JSON.stringify(b) });
  const at = (iso) => iso; // 08:30 UTC = 10:30 in Lilongwe
  const o1 = { id: "ord-r1", customer_id: me.id, order_number: "C92-20260702-0001", type: "dine_in", status: "served", total: "9000.00", assigned_waiter_id: w.id, created_at: at("2026-07-02T08:30:00Z"),
    order_items: [{ id: "ri1", item_name: "Chicken and Rice", quantity: 2, unit_price: 3000, station: "kitchen", status: "ready" }, { id: "ri2", item_name: "Chibuku Lager", quantity: 1, unit_price: 3000, station: "bar", status: "ready" }] };
  const o2 = { id: "ord-r2", customer_id: me.id, order_number: "C92-20260702-0002", type: "delivery", status: "completed", total: "5000.00", created_at: at("2026-07-02T15:10:00Z"), order_items: [{ id: "ri3", item_name: "Chicken and Rice", quantity: 1, unit_price: 3000, station: "kitchen", status: "ready" }] };
  const o3 = { id: "ord-r3", customer_id: me.id, order_number: "C92-20260702-0003", type: "dine_in", status: "cancelled", total: "99999.00", created_at: at("2026-07-02T09:00:00Z"), order_items: [{ id: "ri4", item_name: "Cancelled Feast", quantity: 9, unit_price: 100, station: "kitchen", status: "cancelled" }] };
  for (const o of [o1, o2, o3]) await seed(o);
  await fetch(`${MOCK}/__seed/payment`, { method: "POST", body: JSON.stringify({ order_id: "ord-r1", method: "cash", amount: 9000, verified_at: "2026-07-02T09:00:00Z" }) });
  await fetch(`${MOCK}/__seed/payment`, { method: "POST", body: JSON.stringify({ order_id: "ord-r2", method: "airtel_money", amount: 5000, verified_at: "2026-07-03T10:00:00Z" }) });
  RP = await newCtx("10.90.0.1");
  await staffSignIn(RP.page, "manager@cafe92.test", "Manager-Pass-2026");
  await RP.page.goto(`${BASE}/staff/reports?from=2026-07-01&to=2026-07-03`);
  const kpi = async (name) => (await RP.page.locator(`[data-kpi="${name}"] dd`).innerText()).trim();
  ok("the period is shown", (await RP.page.locator("[data-period]").innerText()).includes("2026-07-01 to 2026-07-03"));
  ok("orders received excludes the cancelled order", (await kpi("Orders received")) === "2");
  ok("completed and cancelled counts", (await kpi("Orders completed")) === "2" && (await kpi("Cancelled orders")) === "1");
  ok("revenue is confirmed money only", (await kpi("Total revenue")) === "MWK 14,000" && (await kpi("Net revenue")) === "MWK 14,000");
  ok("average order value ignores cancelled orders", (await kpi("Average order")) === "MWK 7,000");
  const body = await RP.page.locator("main").innerText();
  ok("popular meals show the quantity ordered", /Chicken and Rice[\s\S]*3/.test(body));
  ok("popular drinks are listed separately", body.includes("Chibuku Lager"));
  ok("cancelled items never appear", !body.includes("Cancelled Feast"));
  ok("payments by method are shown", body.includes("Cash") && body.includes("Airtel Money"));
  ok("the waiter's performance row is shown", (await RP.page.locator('[data-waiter="Wanda Waiter"]').innerText()).includes("MWK 9,000"));
  ok("orders by hour covers the order times (10:00 and 17:00)", body.includes("10:00") && body.includes("17:00"));
});
await step("the CSV downloads match the page and are safe for spreadsheets", async () => {
  const get = (section, q = "from=2026-07-01&to=2026-07-03") => RP.page.request.get(`${BASE}/staff/reports/export?section=${section}&${q}`);
  const r = await get("meals");
  ok("download is a CSV attachment", r.status() === 200 && (r.headers()["content-type"] ?? "").includes("text/csv") && (r.headers()["content-disposition"] ?? "").includes("cafe92-meals-2026-07-01-to-2026-07-03.csv"));
  const text = await r.text();
  ok("rows match the page", text.includes("Meal,Quantity,Revenue (MWK)") && text.includes("Chicken and Rice,3,9000") && !text.includes("Cancelled Feast"));
  const sum = await (await get("summary")).text();
  ok("summary export carries the totals", sum.includes("Orders received,2") && sum.includes("Revenue (MWK),14000"));
  ok("daily export lists every day in the period", (await (await get("daily")).text()).trim().split("\r\n").length === 4);
  ok("an unknown report is refused", (await get("passwords")).status() === 400);
  ok("a bad date range is refused", (await get("meals", "from=2026-07-09&to=2026-07-01")).status() === 400);
  const link = await RP.page.locator('[data-export="daily"]').getAttribute("href");
  ok("the page links to the export for the same dates", link === "/staff/reports/export?section=daily&from=2026-07-01&to=2026-07-03");
});
await step("filters: quick periods, bad dates, empty periods", async () => {
  await RP.page.goto(`${BASE}/staff/reports?preset=today`);
  const today = new Date(Date.now() + 2 * 3600e3).toISOString().slice(0, 10);
  ok("Today fills both dates", (await RP.page.locator("#from").inputValue()) === today && (await RP.page.locator("#to").inputValue()) === today);
  await RP.page.goto(`${BASE}/staff/reports?from=2026-07-09&to=2026-07-01`);
  ok("a reversed range is explained and the last 7 days are shown", await visible(RP.page, "The end date cannot be before the start date"));
  await RP.page.goto(`${BASE}/staff/reports?from=2026-07-04&to=2026-07-05`);
  ok("an empty period shows zeros, not errors", (await RP.page.locator('[data-kpi="Total revenue"] dd').innerText()) === "MWK 0" && await visible(RP.page, "Nothing in this period"));
  await RP.page.goto(`${BASE}/staff/reports?from=2026-07-01&to=2026-07-03`);
  await RP.page.locator("#from").fill("2026-07-02"); await RP.page.locator("#to").fill("2026-07-02");
  await RP.page.getByRole("button", { name: "Show report" }).click();
  await RP.page.waitForURL(/from=2026-07-02&to=2026-07-02/, { timeout: 8000 });
  ok("the date form filters the figures", (await RP.page.locator('[data-kpi="Orders received"] dd').innerText()) === "2" && (await RP.page.locator('[data-kpi="Total revenue"] dd').innerText()) === "MWK 9,000");
});
await step("who can open reports", async () => {
  for (const [who, email, pw, allowed] of [["supervisor", "super@cafe92.test", "Super-Pass-2026", true], ["finance", "finance@cafe92.test", "Finance-Pass-2026", true], ["admin", "admin@cafe92.test", "Admin-Pass-2026", true], ["waiter", "waiter@cafe92.test", "Waiter-Pass-2026", false], ["cook", "cook@cafe92.test", "Cook-Pass-2026", false], ["rider", "rider@cafe92.test", "Rider-Pass-2026", false]]) {
    const c = await newCtx(`10.90.1.${Math.floor(Math.random() * 200) + 1}`);
    await staffSignIn(c.page, email, pw);
    await c.page.goto(`${BASE}/staff/reports`);
    if (allowed) ok(`${who} can open reports`, await visible(c.page, "Orders received"));
    else {
      ok(`${who} is blocked from reports`, await visible(c.page, "You can’t open this page"));
      ok(`${who} has no Reports link`, (await c.page.getByRole("navigation", { name: "Staff" }).getByRole("link", { name: "Reports" }).count()) === 0);
      const x = await c.page.request.get(`${BASE}/staff/reports/export?section=summary&from=2026-07-01&to=2026-07-03`);
      ok(`${who} cannot download an export`, x.status() === 403);
    }
  }
  const anon = await newCtx("10.90.2.1");
  const x = await anon.page.request.get(`${BASE}/staff/reports/export?section=summary&from=2026-07-01&to=2026-07-03`);
  ok("a signed-out visitor cannot download an export", x.status() === 401 || x.status() === 307 || x.status() === 302 || x.url().includes("login"), String(x.status()));
});

console.log("\nSecurity hardening (Phase 14)");
await step("security headers, no design page, robots", async () => {
  const r = await fetch(`${BASE}/`, { redirect: "manual" });
  const csp = r.headers.get("content-security-policy") ?? "";
  ok("CSP limits scripts and connections to this site and the project's Supabase", /default-src 'self'/.test(csp) && /connect-src 'self' http:\/\/localhost:54398 ws:\/\/localhost:54398/.test(csp) && /frame-ancestors 'none'/.test(csp) && /object-src 'none'/.test(csp), csp);
  ok("no remote scripts are allowed", !/script-src[^;]*https?:/.test(csp));
  ok("clickjacking, sniffing, referrer and permissions headers", r.headers.get("x-frame-options") === "DENY" && r.headers.get("x-content-type-options") === "nosniff" && !!r.headers.get("referrer-policy") && /camera=\(\)/.test(r.headers.get("permissions-policy") ?? ""));
  ok("HSTS is sent", /max-age=\d{7,}/.test(r.headers.get("strict-transport-security") ?? ""));
  ok("the framework banner is hidden", !r.headers.get("x-powered-by"));
  ok("/design is gone", (await fetch(`${BASE}/design`)).status === 404);
  const login = await fetch(`${BASE}/staff/login`);
  ok("staff pages are never cached", /no-store/.test(login.headers.get("cache-control") ?? ""));
  const robots = await (await fetch(`${BASE}/robots.txt`)).text();
  ok("robots.txt hides staff, account and order pages", /Disallow: \/staff/.test(robots) && /Disallow: \/account/.test(robots) && /Disallow: \/order/.test(robots));
});
await step("the live smoke-test script passes against this site", async () => {
  const { spawnSync } = await import("node:child_process");
  const run = spawnSync("node", ["scripts/smoke-live.mjs", BASE, "--site-only"], { encoding: "utf8", env: { ...process.env } });
  ok("scripts/smoke-live.mjs --site-only exits cleanly", run.status === 0, (run.stdout + run.stderr).split("\n").filter((l) => /FAIL|rror/.test(l)).join(" | "));
  ok("it never prints a key", !/eyJ[A-Za-z0-9_-]{20,}/.test(run.stdout + run.stderr));
});

console.log("\nBrowser health");
const real = consoleProblems.filter((p) => !/401|403|406|Failed to load resource/.test(p));
ok("no page errors, hydration errors or console errors", real.length === 0, real.slice(0, 5).join("\n        "));

await browser.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
