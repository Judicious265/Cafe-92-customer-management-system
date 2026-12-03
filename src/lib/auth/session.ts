import "server-only";
import { cookies } from "next/headers";
import { connection } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { SESSION_DAYS, getAuthSecret } from "./config";
import { SESSION_COOKIE } from "./cookie-name";
import { hashSessionToken, newSessionToken } from "./tokens";
import { PUBLIC_CUSTOMER_COLUMNS, type PublicCustomer } from "./types";

const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

/** Create a server-side session and set the cookie. Only a keyed hash of the token is stored. */
export async function createSession(customerId: string): Promise<void> {
  const token = newSessionToken();
  const expires = new Date(Date.now() + SESSION_DAYS * 86_400_000);
  const { error } = await createAdminClient().from("customer_sessions").insert({
    customer_id: customerId,
    token_hash: hashSessionToken(getAuthSecret(), token),
    expires_at: expires.toISOString(),
  });
  if (error) throw new Error(`Could not create session: ${error.message}`);

  (await cookies()).set(SESSION_COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    expires,
  });
}

/**
 * The signed-in customer, or null. Always checks the database, so logout, password reset
 * and expiry take effect immediately. Not memoised on purpose: a stale value after a
 * mutation within the same request would show outdated account state.
 */
export async function getCurrentCustomer(): Promise<PublicCustomer | null> {
  // The cookie read is the dynamic access; it must stay outside any try/catch so Next's
  // rendering signals are never swallowed.
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token || !TOKEN_RE.test(token)) return null;
  await connection(); // the lookup below depends on the current time

  try {
    const db = createAdminClient();
    const { data: session } = await db
      .from("customer_sessions")
      .select("customer_id")
      .eq("token_hash", hashSessionToken(getAuthSecret(), token))
      .is("revoked_at", null)
      .gt("expires_at", new Date().toISOString())
      .maybeSingle();
    if (!session) return null;

    const { data: customer } = await db
      .from("customers")
      .select(PUBLIC_CUSTOMER_COLUMNS)
      .eq("id", session.customer_id)
      .maybeSingle();
    return (customer as PublicCustomer | null) ?? null;
  } catch (e) {
    // Backend not configured or unreachable: treat as signed out rather than breaking every page.
    console.error("session lookup failed:", e instanceof Error ? e.message : e);
    return null;
  }
}

/** Revoke the current session and clear the cookie. */
export async function destroySession(): Promise<void> {
  const store = await cookies();
  const token = store.get(SESSION_COOKIE)?.value;
  if (token && TOKEN_RE.test(token)) {
    await createAdminClient()
      .from("customer_sessions")
      .update({ revoked_at: new Date().toISOString() })
      .eq("token_hash", hashSessionToken(getAuthSecret(), token))
      .is("revoked_at", null);
  }
  store.delete(SESSION_COOKIE);
}

/** Revoke every session for a customer (after a PIN/password reset or change). */
export async function revokeAllSessions(customerId: string): Promise<void> {
  await createAdminClient()
    .from("customer_sessions")
    .update({ revoked_at: new Date().toISOString() })
    .eq("customer_id", customerId)
    .is("revoked_at", null);
}
