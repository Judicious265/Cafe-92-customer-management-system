import "server-only";
import { headers } from "next/headers";
import { createAdminClient } from "@/lib/supabase/admin";

/**
 * Atomic fixed-window limiter backed by the hit_rate_limit() SQL function.
 * Fails CLOSED: if the limiter cannot be reached the request is refused, because this
 * guards login and SMS endpoints where failing open would remove brute-force protection.
 */
export async function allow(key: string, limit: number, windowSeconds: number): Promise<boolean> {
  const { data, error } = await createAdminClient().rpc("hit_rate_limit", {
    p_key: key,
    p_limit: limit,
    p_window_seconds: windowSeconds,
  });
  if (error) {
    console.error("rate limiter unavailable", error.message);
    return false;
  }
  return data === true;
}

/** Best-effort client IP. On Vercel the platform sets x-forwarded-for / x-real-ip. */
export async function clientIp(): Promise<string> {
  const h = await headers();
  const forwarded = h.get("x-forwarded-for")?.split(",")[0]?.trim();
  return forwarded || h.get("x-real-ip") || "unknown";
}
