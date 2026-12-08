"use server";

import { revalidatePath } from "next/cache";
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

export type PaymentRefState = { error?: string; ok?: boolean };

/** The customer says "I have paid" and gives the transaction reference. Finance still has to verify it. */
export async function submitPaymentReferenceAction(_prev: PaymentRefState, fd: FormData): Promise<PaymentRefState> {
  const me = await getCurrentCustomer();
  if (!me) return { error: "Your session has ended. Please sign in again." };
  const orderId = String(fd.get("orderId") ?? "");
  const reference = String(fd.get("reference") ?? "").trim();
  if (!/^[0-9a-f-]{36}$/i.test(orderId)) return { error: "That request is not valid." };
  if (reference.length > 60) return { error: "That reference is too long." };

  const ip = await clientIp();
  const [okCustomer, okIp] = await Promise.all([allow(`payref:c:${me.id}`, 10, 900), allow(`payref:ip:${ip}`, 30, 900)]);
  if (!okCustomer || !okIp) return { error: "Too many attempts. Please wait a few minutes and try again." };

  const { error } = await createAdminClient().rpc("submit_payment_reference", { p_customer: me.id, p_order: orderId, p_reference: reference });
  if (error) {
    if (!error.message?.startsWith("C92: ")) console.error("submit_payment_reference failed:", error.message);
    return { error: friendlyOrderError(error.message) };
  }
  revalidatePath(`/order`, "layout");
  return { ok: true };
}

export type FeedbackState = { error?: string; ok?: boolean };

/** The customer rates a finished order. One rating per order; a low rating is raised as a complaint. */
export async function submitFeedbackAction(_prev: FeedbackState, fd: FormData): Promise<FeedbackState> {
  const me = await getCurrentCustomer();
  if (!me) return { error: "Your session has ended. Please sign in again." };
  const orderId = String(fd.get("orderId") ?? "");
  const rating = Number(fd.get("rating"));
  const comment = String(fd.get("comment") ?? "").trim();
  if (!/^[0-9a-f-]{36}$/i.test(orderId)) return { error: "That request is not valid." };
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) return { error: "Please choose a rating from 1 to 5." };
  if (comment.length > 500) return { error: "Please keep your comment under 500 characters." };

  const ip = await clientIp();
  const [okCustomer, okIp] = await Promise.all([allow(`feedback:c:${me.id}`, 10, 900), allow(`feedback:ip:${ip}`, 30, 900)]);
  if (!okCustomer || !okIp) return { error: "Too many attempts. Please wait a few minutes and try again." };

  const { error } = await createAdminClient().rpc("submit_feedback", { p_customer: me.id, p_order: orderId, p_rating: rating, p_comment: comment || null });
  if (error) {
    if (!error.message?.startsWith("C92: ")) console.error("submit_feedback failed:", error.message);
    return { error: error.message?.startsWith("C92: ") ? error.message.slice(5) : "We could not save your feedback. Please try again." };
  }
  revalidatePath(`/order`, "layout");
  return { ok: true };
}
