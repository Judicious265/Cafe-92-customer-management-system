"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { allow, clientIp } from "@/lib/auth/rate-limit";
import { createClient } from "@/lib/supabase/server";
import { friendlyOrderError } from "@/lib/orders/checkout";
import { getStaff } from "./session";

export type StaffFormState = { error?: string; ok?: boolean };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STEPS = new Set(["received", "confirmed", "served", "cancelled", "completed"]);

export async function staffLoginAction(_prev: StaffFormState, fd: FormData): Promise<StaffFormState> {
  const email = String(fd.get("email") ?? "").trim().toLowerCase();
  const password = String(fd.get("password") ?? "");
  if (!email || !password || email.length > 254 || password.length > 200) return { error: "Enter your email and password." };

  const ip = await clientIp();
  const [okIp, okEmail] = await Promise.all([allow(`staff:ip:${ip}`, 20, 600), allow(`staff:email:${email}`, 8, 900)]);
  if (!okIp || !okEmail) return { error: "Too many attempts. Please wait a few minutes and try again." };

  const sb = await createClient();
  const { error } = await sb.auth.signInWithPassword({ email, password });
  if (error) return { error: "That email or password is not correct." };

  const { data: role } = await sb.rpc("current_role_code");
  if (!role) {
    await sb.auth.signOut();
    return { error: "This account is not set up as active staff. Please ask a manager." };
  }
  redirect("/staff");
}

export async function staffLogoutAction() {
  const sb = await createClient();
  await sb.auth.signOut();
  redirect("/staff/login");
}

/** Accept, confirm, serve or cancel an order. The database function decides whether the step is allowed. */
export async function advanceOrderAction(_prev: StaffFormState, fd: FormData): Promise<StaffFormState> {
  const orderId = String(fd.get("orderId") ?? "");
  const to = String(fd.get("to") ?? "");
  const note = String(fd.get("note") ?? "").trim();
  if (!UUID.test(orderId) || !STEPS.has(to)) return { error: "That action is not valid." };
  if (!(await getStaff())) return { error: "Your session has ended. Please sign in again." };

  const sb = await createClient();
  const { error } = await sb.rpc("advance_order", { p_order: orderId, p_to: to, p_note: note || null });
  if (error) {
    if (!error.message?.startsWith("C92: ")) console.error("advance_order failed:", error.message);
    return { error: friendlyOrderError(error.message) };
  }
  revalidatePath("/staff/waiter");
  revalidatePath("/staff/delivery");
  return { ok: true };
}

export async function closeSessionAction(_prev: StaffFormState, fd: FormData): Promise<StaffFormState> {
  const id = String(fd.get("sessionId") ?? "");
  if (!UUID.test(id)) return { error: "That action is not valid." };
  if (!(await getStaff())) return { error: "Your session has ended. Please sign in again." };
  const sb = await createClient();
  const { error } = await sb.rpc("close_table_session", { p_session: id });
  if (error) return { error: friendlyOrderError(error.message) };
  revalidatePath("/staff/waiter");
  return { ok: true };
}

const STATIONS = new Set(["kitchen", "bar"]);

/** Start preparing, mark ready, or take back a "ready" for one station of an order. */
export async function setStationAction(_prev: StaffFormState, fd: FormData): Promise<StaffFormState> {
  const orderId = String(fd.get("orderId") ?? "");
  const station = String(fd.get("station") ?? "");
  const to = String(fd.get("to") ?? "");
  if (!UUID.test(orderId) || !STATIONS.has(station) || (to !== "preparing" && to !== "ready")) return { error: "That action is not valid." };
  if (!(await getStaff())) return { error: "Your session has ended. Please sign in again." };
  const sb = await createClient();
  const { error } = await sb.rpc("set_station_state", { p_order: orderId, p_station: station, p_to: to });
  if (error) {
    if (!error.message?.startsWith("C92: ")) console.error("set_station_state failed:", error.message);
    return { error: friendlyOrderError(error.message) };
  }
  revalidatePath(`/staff/${station}`);
  return { ok: true };
}

/** "We have run out" / "back in stock". Customers see the change on their next page load. */
export async function setAvailabilityAction(_prev: StaffFormState, fd: FormData): Promise<StaffFormState> {
  const itemId = String(fd.get("itemId") ?? "");
  const available = String(fd.get("available") ?? "");
  if (!UUID.test(itemId) || (available !== "true" && available !== "false")) return { error: "That action is not valid." };
  if (!(await getStaff())) return { error: "Your session has ended. Please sign in again." };
  const sb = await createClient();
  const { error } = await sb.rpc("set_item_availability", { p_item: itemId, p_available: available === "true" });
  if (error) {
    if (!error.message?.startsWith("C92: ")) console.error("set_item_availability failed:", error.message);
    return { error: friendlyOrderError(error.message) };
  }
  revalidatePath("/staff/kitchen");
  revalidatePath("/staff/bar");
  revalidatePath("/menu");
  return { ok: true };
}

const RIDER_STEPS = new Set(["accept", "picked_up", "delivered", "failed", "decline"]);

/** Supervisor: give a delivery order to a rider (or move it to another rider). */
export async function assignDeliveryAction(_prev: StaffFormState, fd: FormData): Promise<StaffFormState> {
  const orderId = String(fd.get("orderId") ?? "");
  const riderId = String(fd.get("riderId") ?? "");
  if (!UUID.test(orderId)) return { error: "That action is not valid." };
  if (!UUID.test(riderId)) return { error: "Choose a rider." };
  if (!(await getStaff())) return { error: "Your session has ended. Please sign in again." };
  const sb = await createClient();
  const { error } = await sb.rpc("assign_delivery", { p_order: orderId, p_rider: riderId });
  if (error) {
    if (!error.message?.startsWith("C92: ")) console.error("assign_delivery failed:", error.message);
    return { error: friendlyOrderError(error.message) };
  }
  revalidatePath("/staff/delivery");
  return { ok: true };
}

/** Rider: accept, collect, deliver, decline or report a failed delivery. The database checks the order of steps. */
export async function riderUpdateAction(_prev: StaffFormState, fd: FormData): Promise<StaffFormState> {
  const assignmentId = String(fd.get("assignmentId") ?? "");
  const step = String(fd.get("step") ?? "");
  const note = String(fd.get("note") ?? "").trim();
  if (!UUID.test(assignmentId) || !RIDER_STEPS.has(step)) return { error: "That action is not valid." };
  if (!(await getStaff())) return { error: "Your session has ended. Please sign in again." };
  const sb = await createClient();
  const { error } = await sb.rpc("rider_update", { p_assignment: assignmentId, p_step: step, p_note: note || null });
  if (error) {
    if (!error.message?.startsWith("C92: ")) console.error("rider_update failed:", error.message);
    return { error: friendlyOrderError(error.message) };
  }
  revalidatePath("/staff/rider");
  return { ok: true };
}

const METHODS = new Set(["cash", "airtel_money", "tnm_mpamba", "bank_transfer"]);

async function finance(
  fn: string, args: Record<string, unknown>,
): Promise<StaffFormState> {
  if (!(await getStaff())) return { error: "Your session has ended. Please sign in again." };
  const sb = await createClient();
  const { error } = await sb.rpc(fn, args);
  if (error) {
    if (!error.message?.startsWith("C92: ")) console.error(`${fn} failed:`, error.message);
    return { error: friendlyOrderError(error.message) };
  }
  revalidatePath("/staff/finance");
  revalidatePath("/staff/finance/summary");
  return { ok: true };
}

/** Finance: confirm a payment. Electronic payments need the transaction reference (the database insists). */
export async function confirmPaymentAction(_prev: StaffFormState, fd: FormData): Promise<StaffFormState> {
  const id = String(fd.get("paymentId") ?? "");
  const method = String(fd.get("method") ?? "");
  if (!UUID.test(id) || (method && !METHODS.has(method))) return { error: "That action is not valid." };
  return finance("confirm_payment", {
    p_payment: id, p_method: method || null,
    p_reference: String(fd.get("reference") ?? "").trim() || null, p_note: String(fd.get("note") ?? "").trim() || null,
  });
}

export async function rejectPaymentAction(_prev: StaffFormState, fd: FormData): Promise<StaffFormState> {
  const id = String(fd.get("paymentId") ?? "");
  if (!UUID.test(id)) return { error: "That action is not valid." };
  return finance("reject_payment", { p_payment: id, p_reason: String(fd.get("reason") ?? "").trim() });
}

export async function refundPaymentAction(_prev: StaffFormState, fd: FormData): Promise<StaffFormState> {
  const id = String(fd.get("paymentId") ?? "");
  if (!UUID.test(id)) return { error: "That action is not valid." };
  return finance("refund_payment", { p_payment: id, p_reason: String(fd.get("reason") ?? "").trim() });
}

export async function recordExpenseAction(_prev: StaffFormState, fd: FormData): Promise<StaffFormState> {
  const amount = Number(String(fd.get("amount") ?? "").replace(/,/g, ""));
  const date = String(fd.get("date") ?? "");
  if (!Number.isFinite(amount) || amount <= 0) return { error: "Enter a valid amount." };
  if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) return { error: "Enter a valid date." };
  return finance("record_expense", {
    p_description: String(fd.get("description") ?? "").trim(), p_category: String(fd.get("category") ?? "").trim() || null,
    p_amount: amount, p_incurred_on: date || null,
  });
}

export async function approveExpenseAction(_prev: StaffFormState, fd: FormData): Promise<StaffFormState> {
  const id = String(fd.get("expenseId") ?? "");
  if (!UUID.test(id)) return { error: "That action is not valid." };
  return finance("approve_expense", { p_expense: id });
}
