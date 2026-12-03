import { createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";

/** 256-bit random session token, URL-safe. Only its keyed hash is ever stored. */
export function newSessionToken(): string {
  return randomBytes(32).toString("base64url");
}

/** Cryptographically random 6-digit code. */
export function newOtpCode(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, "0");
}

/** Keyed hash (HMAC-SHA256) so a database leak alone cannot be used to forge sessions or codes. */
export function hmacHex(secret: string, data: string): string {
  return createHmac("sha256", secret).update(data).digest("hex");
}

export function safeEqualHex(a: string, b: string): boolean {
  const x = Buffer.from(a, "utf8");
  const y = Buffer.from(b, "utf8");
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Domain-separated hash of a one-time code, bound to the customer, purpose and phone it was issued for. */
export function hashOtp(secret: string, customerId: string, purpose: string, phone: string, code: string): string {
  return hmacHex(secret, `otp:${customerId}:${purpose}:${phone}:${code}`);
}

export function hashSessionToken(secret: string, token: string): string {
  return hmacHex(secret, `session:${token}`);
}
