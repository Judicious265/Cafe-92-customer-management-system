import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { maskPhone, normalizeMalawiPhone } from "../phone.ts";
import { sendSms } from "../sms.ts";
import { hashOtp, hashSessionToken, newOtpCode, newSessionToken, safeEqualHex } from "../tokens.ts";
import {
  safeNextPath,
  validateNickname,
  validateOtp,
  validatePreferredName,
  validateSecret,
} from "../validators.ts";

describe("normalizeMalawiPhone", () => {
  for (const input of ["0999123456", "999123456", "265999123456", "+265 999 123 456", "00265999123456", "(0)999-123-456", " +265999123456 "]) {
    it(`accepts ${JSON.stringify(input)}`, () => assert.equal(normalizeMalawiPhone(input), "+265999123456"));
  }
  it("accepts 88x numbers", () => assert.equal(normalizeMalawiPhone("0881234567"), "+265881234567"));
  for (const input of ["", "abc", "099912345", "09991234567", "+254712345678", "0199123456", "+2651234567", "999 12"]) {
    it(`rejects ${JSON.stringify(input)}`, () => assert.equal(normalizeMalawiPhone(input), null));
  }
  it("masks for display", () => assert.equal(maskPhone("+265999123456"), "+26599***56"));
});

describe("validateNickname", () => {
  for (const ok of ["Chikondi", "a_b", "x.y-z", "abc", "A".repeat(20)]) {
    it(`accepts ${ok}`, () => assert.equal(validateNickname(ok), null));
  }
  for (const bad of ["ab", "A".repeat(21), "has space", "emoji😀", "semi;colon", "a%b", ""]) {
    it(`rejects ${JSON.stringify(bad)}`, () => assert.notEqual(validateNickname(bad), null));
  }
});

describe("validateSecret", () => {
  it("accepts a good 6-digit PIN", () => assert.equal(validateSecret("482915"), null));
  it("accepts an 8-digit PIN", () => assert.equal(validateSecret("48291507"), null));
  it("accepts a good password", () => assert.equal(validateSecret("sunny-Lilongwe-92"), null));
  for (const pin of ["12345", "123456789", "123456", "000000", "654321", "12345678"]) {
    it(`rejects PIN ${pin}`, () => assert.notEqual(validateSecret(pin), null));
  }
  it("rejects short passwords", () => assert.notEqual(validateSecret("abc123"), null));
  it("rejects common passwords", () => assert.notEqual(validateSecret("Password"), null));
  it("rejects a password containing the nickname", () => assert.notEqual(validateSecret("xxChikondixx", "Chikondi"), null));
  it("rejects absurdly long passwords", () => assert.notEqual(validateSecret("a".repeat(129)), null));
});

describe("validators", () => {
  it("preferred name length and characters", () => {
    assert.equal(validatePreferredName("Chikondi Banda"), null);
    assert.notEqual(validatePreferredName("x".repeat(41)), null);
    assert.notEqual(validatePreferredName("<script>"), null);
  });
  it("otp must be exactly 6 digits", () => {
    assert.equal(validateOtp("012345"), null);
    for (const bad of ["12345", "1234567", "12345a", "", " 123456"]) assert.notEqual(validateOtp(bad), null);
  });
  it("safeNextPath blocks open redirects", () => {
    assert.equal(safeNextPath("/account"), "/account");
    assert.equal(safeNextPath("/menu?x=1"), "/menu?x=1");
    for (const bad of ["https://evil.com", "//evil.com", "/\\evil.com", "javascript:alert(1)", "account", "", null, undefined, "/a\nb"]) {
      assert.equal(safeNextPath(bad as string | null | undefined), null, String(bad));
    }
  });
});

describe("tokens", () => {
  it("session tokens are long, unique and URL-safe", () => {
    const a = newSessionToken();
    const b = newSessionToken();
    assert.notEqual(a, b);
    assert.match(a, /^[A-Za-z0-9_-]{43}$/);
  });
  it("otp codes are 6 digits and not constant", () => {
    const codes = new Set(Array.from({ length: 50 }, newOtpCode));
    for (const c of codes) assert.match(c, /^\d{6}$/);
    assert.ok(codes.size > 20);
  });
  it("hashes are keyed and domain-separated", () => {
    const s = "s".repeat(32);
    assert.equal(hashSessionToken(s, "t"), hashSessionToken(s, "t"));
    assert.notEqual(hashSessionToken(s, "t"), hashSessionToken("x".repeat(32), "t"));
    assert.notEqual(hashSessionToken(s, "t"), hashOtp(s, "c", "p", "ph", "t"));
    assert.notEqual(hashOtp(s, "c1", "recover", "+265999123456", "123456"), hashOtp(s, "c2", "recover", "+265999123456", "123456"));
    assert.notEqual(hashOtp(s, "c1", "recover", "+265999123456", "123456"), hashOtp(s, "c1", "verify_phone", "+265999123456", "123456"));
  });
  it("safeEqualHex compares correctly and handles length differences", () => {
    assert.ok(safeEqualHex("abc", "abc"));
    assert.ok(!safeEqualHex("abc", "abd"));
    assert.ok(!safeEqualHex("abc", "abcd"));
  });
});

describe("sendSms", () => {
  const okResponse = (code: number) =>
    new Response(JSON.stringify({ SMSMessageData: { Recipients: [{ statusCode: code }] } }), { status: 201 });

  it("dev mode without credentials succeeds without calling the network", async () => {
    const r = await sendSms("+265999123456", "hi", {
      env: { NODE_ENV: "development" },
      fetchImpl: (() => { throw new Error("must not fetch"); }) as unknown as typeof fetch,
    });
    assert.deepEqual(r, { ok: true, dev: true });
  });
  it("production without credentials reports not_configured", async () => {
    assert.deepEqual(await sendSms("+265999123456", "hi", { env: { NODE_ENV: "production" } }), { ok: false, reason: "not_configured" });
  });
  it("posts the expected request and accepts success codes", async () => {
    let seen: { url: string; init: RequestInit } | null = null;
    const r = await sendSms("+265999123456", "code 123456", {
      env: { AT_USERNAME: "cafe92", AT_API_KEY: "key", AT_SENDER_ID: "CAFE92", NODE_ENV: "production" },
      fetchImpl: (async (url: string, init: RequestInit) => { seen = { url, init }; return okResponse(101); }) as unknown as typeof fetch,
    });
    assert.deepEqual(r, { ok: true });
    assert.equal(seen!.url, "https://api.africastalking.com/version1/messaging");
    const headers = seen!.init.headers as Record<string, string>;
    assert.equal(headers.apiKey, "key");
    const body = seen!.init.body as URLSearchParams;
    assert.equal(body.get("username"), "cafe92");
    assert.equal(body.get("to"), "+265999123456");
    assert.equal(body.get("from"), "CAFE92");
  });
  it("uses the sandbox host for the sandbox username and honours AT_BASE_URL", async () => {
    const urls: string[] = [];
    const f = (async (url: string) => { urls.push(url); return okResponse(100); }) as unknown as typeof fetch;
    await sendSms("+265999123456", "x", { env: { AT_USERNAME: "sandbox", AT_API_KEY: "k" }, fetchImpl: f });
    await sendSms("+265999123456", "x", { env: { AT_USERNAME: "u", AT_API_KEY: "k", AT_BASE_URL: "https://example.test/sms" }, fetchImpl: f });
    assert.match(urls[0], /sandbox/);
    assert.equal(urls[1], "https://example.test/sms");
  });
  it("treats failure codes, HTTP errors and network errors as failures", async () => {
    const env = { AT_USERNAME: "u", AT_API_KEY: "k" };
    assert.deepEqual(await sendSms("+265999123456", "x", { env, fetchImpl: (async () => okResponse(403)) as unknown as typeof fetch }), { ok: false, reason: "rejected" });
    assert.deepEqual(await sendSms("+265999123456", "x", { env, fetchImpl: (async () => new Response("no", { status: 401 })) as unknown as typeof fetch }), { ok: false, reason: "rejected" });
    assert.deepEqual(await sendSms("+265999123456", "x", { env, fetchImpl: (async () => { throw new Error("down"); }) as unknown as typeof fetch }), { ok: false, reason: "network" });
  });
});
