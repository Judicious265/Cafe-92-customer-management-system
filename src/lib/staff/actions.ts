"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { allow, clientIp } from "@/lib/auth/rate-limit";
import { createClient } from "@/lib/supabase/server";
import { friendlyOrderError } from "@/lib/orders/checkout";
import { getStaff } from "./session";

export type StaffFormState = { error?: string; ok?: boolean };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STEPS = new Set(["received", "confirmed", "served", "cancelled"]);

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
