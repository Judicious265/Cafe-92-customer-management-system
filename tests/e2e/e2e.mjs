import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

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
  try { await fn(); } catch (e) { fail++; console.log(`  FAIL  ${name} (threw)\n        ${String(e.message).split("\n")[0]}`); }
}

const browser = await chromium.launch();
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

console.log("\nBrowser health");
const real = consoleProblems.filter((p) => !/401|403|406|Failed to load resource/.test(p));
ok("no page errors, hydration errors or console errors", real.length === 0, real.slice(0, 5).join("\n        "));

await browser.close();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
