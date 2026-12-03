"use server";

import { allow, clientIp } from "@/lib/auth/rate-limit";
import { getCurrentCustomer } from "@/lib/auth/session";
import { createAdminClient } from "@/lib/supabase/admin";
import { friendlyOrderError, parseCheckout } from "./checkout";

export type CheckoutState = {
  error?: string;
  fieldErrors?: Record<string, string>;
  /** Set on success; the client then clears the cart and opens the confirmation page. */
  orderNumber?: string;
};

export async function placeOrderAction(_prev: CheckoutState, fd: FormData): Promise<CheckoutState> {
  const me = await getCurrentCustomer();
  if (!me) return { error: "Your session has ended. Please sign in again; your cart is saved." };

  const ip = await clientIp();
  const [okCustomer, okIp] = await Promise.all([
    allow(`order:c:${me.id}`, 10, 600),
    allow(`order:ip:${ip}`, 30, 600),
  ]);
  if (!okCustomer || !okIp) return { error: "You are placing orders very quickly. Please wait a few minutes and try again." };

  const parsed = parseCheckout((k) => String(fd.get(k) ?? ""));
  if (!parsed.ok) return { error: parsed.error, fieldErrors: parsed.fieldErrors };

  // The customer id comes from the verified session, never from the form.
  const { data, error } = await createAdminClient().rpc("place_order", { p: { ...parsed.data, customer_id: me.id } });
  if (error) {
    if (!error.message?.startsWith("C92: ")) console.error("place_order failed:", error.message);
    return { error: friendlyOrderError(error.message) };
  }
  const result = data as { order_number?: string } | null;
  if (!result?.order_number) return { error: friendlyOrderError(undefined) };
  return { orderNumber: result.order_number };
}
