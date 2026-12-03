import "server-only";

export const SESSION_DAYS = 30;
export const OTP_TTL_MINUTES = 10;
export const OTP_MAX_ATTEMPTS = 5;
export const MAX_FAILED_LOGINS = 5;
export const LOCKOUT_MINUTES = 15;

/** Server-side key for hashing session tokens and one-time codes. */
export function getAuthSecret(): string {
  const s = process.env.CUSTOMER_SESSION_SECRET;
  if (!s || s.length < 32) {
    throw new Error("CUSTOMER_SESSION_SECRET must be set to a random string of at least 32 characters.");
  }
  return s;
}
