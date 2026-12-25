import "server-only";
import { cache } from "react";
import { createClient } from "@/lib/supabase/server";

export type StaffRole = "waiter" | "kitchen" | "bartender" | "delivery" | "finance" | "supervisor" | "manager" | "admin";
export type Staff = { id: string; name: string; role: StaffRole };

export const ROLE_LABELS: Record<StaffRole, string> = {
  waiter: "Waiter", kitchen: "Kitchen", bartender: "Bartender", delivery: "Delivery",
  finance: "Finance", supervisor: "Supervisor", manager: "Manager", admin: "System admin",
};

/**
 * The signed-in employee, or null. The identity is verified with Supabase Auth on every call
 * (getUser, not the cookie contents), and the role is read from the database, never from the browser.
 */
export const getStaff = cache(async (): Promise<Staff | null> => {
  const sb = await createClient();
  const { data: { user } } = await sb.auth.getUser();
  if (!user) return null;
  const { data: role } = await sb.rpc("current_role_code"); // null for inactive or non-staff accounts
  if (!role) return null;
  const { data: emp } = await sb.from("employees").select("full_name").eq("id", user.id).maybeSingle();
  return { id: user.id, name: emp?.full_name ?? "Staff", role: role as StaffRole };
});

export type Access = { ok: true; staff: Staff } | { ok: false; reason: "signed-out" | "wrong-role" };

/**
 * For staff pages. Returns a result instead of redirecting: these pages stream, and a redirect after
 * streaming has begun is unreliable. Callers render <AccessDenied> when ok is false.
 */
export async function checkStaff(allowed?: StaffRole[]): Promise<Access> {
  const staff = await getStaff();
  if (!staff) return { ok: false, reason: "signed-out" };
  if (allowed && !allowed.includes(staff.role)) return { ok: false, reason: "wrong-role" };
  return { ok: true, staff };
}

export const WAITER_ROLES: StaffRole[] = ["waiter", "supervisor", "manager"];
export const KITCHEN_ROLES: StaffRole[] = ["kitchen", "supervisor", "manager"];
export const BAR_ROLES: StaffRole[] = ["bartender", "supervisor", "manager"];
export const TABLE_ADMIN_ROLES: StaffRole[] = ["supervisor", "manager", "admin"];
export const DELIVERY_ADMIN_ROLES: StaffRole[] = ["supervisor", "manager"];
export const RIDER_ROLES: StaffRole[] = ["delivery"];
export const FINANCE_ROLES: StaffRole[] = ["finance", "manager"];
export const REPORT_ROLES: StaffRole[] = ["supervisor", "manager", "finance", "admin"];
export const ADMIN_ROLES: StaffRole[] = ["admin"];
/** Who may open the menu page: edit directly (admin, supervisor), suggest changes (kitchen, bartender) or approve them (manager too). */
export const MENU_ROLES: StaffRole[] = ["admin", "supervisor", "manager", "kitchen", "bartender"];
export const MENU_DIRECT_ROLES: StaffRole[] = ["admin", "supervisor"];
export const MENU_PROPOSE_ROLES: StaffRole[] = ["kitchen", "bartender"];
export const MENU_APPROVER_ROLES: StaffRole[] = ["admin", "supervisor", "manager"];
export const OVERVIEW_ROLES: StaffRole[] = ["supervisor", "manager", "admin"];
