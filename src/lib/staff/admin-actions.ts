"use server";

import { randomInt } from "node:crypto";
import { revalidatePath } from "next/cache";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { friendlyOrderError } from "@/lib/orders/checkout";
import type { AdminFormState } from "./admin-types";
import { getStaff, MENU_APPROVER_ROLES, MENU_DIRECT_ROLES, MENU_PROPOSE_ROLES, type StaffRole } from "./session";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STATIONS = new Set(["kitchen", "bar"]);
const ROLE_CODES = new Set(["waiter", "kitchen", "bartender", "delivery", "finance", "supervisor", "manager", "admin"]);
const SESSION_ENDED = "Your session has ended. Please sign in again.";

const text = (fd: FormData, k: string) => String(fd.get(k) ?? "").trim();
const flag = (fd: FormData, k: string) => fd.get(k) === "on";
function money(fd: FormData, k: string): number | null {
  const raw = text(fd, k).replace(/,/g, "");
  if (raw === "") return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : NaN;
}
const isHttps = (u: string) => { try { return new URL(u).protocol === "https:"; } catch { return false; } };
/** A picture link is accepted if it is https, or if it is one this app uploaded to its own storage. */
const OWN_STORAGE = `${process.env.NEXT_PUBLIC_SUPABASE_URL ?? "https://invalid.invalid"}/storage/v1/object/public/public-media/`;
const isPictureLink = (u: string) => isHttps(u) || u.startsWith(OWN_STORAGE);

/** Every admin action starts here: the role comes from the database, never from the form. */
async function guard(roles: StaffRole[]) {
  const staff = await getStaff();
  if (!staff) return { error: SESSION_ENDED } as const;
  if (!roles.includes(staff.role)) return { error: "Your role cannot do this." } as const;
  return { staff } as const;
}

function fail(error: { message?: string } | null, label: string): AdminFormState {
  if (!error?.message?.startsWith("C92: ")) console.error(`${label} failed:`, error?.message);
  // Row-level-security refusals and database check failures get a plain message; C92 messages are already plain.
  if (error?.message?.startsWith("C92: ")) return { error: friendlyOrderError(error.message) };
  if (/duplicate key/.test(error?.message ?? "")) return { error: "That name is already in use. Choose a different one." };
  if (/violates check constraint/.test(error?.message ?? "")) return { error: "One of the values is not allowed. Please check the form." };
  return { error: "That could not be saved. Please check the form and try again." };
}

const done = (paths: string[], message = "Saved."): AdminFormState => {
  for (const p of paths) revalidatePath(p);
  return { ok: true, message };
};

// Kitchen / bartender: the change is only recorded as a request; nothing on the menu changes until it is approved.
async function propose(kind: "item" | "category", target: string | null, payload: Record<string, unknown>): Promise<AdminFormState> {
  const { error } = await (await createClient()).rpc("propose_menu_change", { p_kind: kind, p_target: target, p_payload: payload });
  return error ? fail(error, "proposeMenuChange") : done(["/staff/menu"], "Sent for approval. The menu will change once a manager, supervisor or administrator approves it.");
}

export async function decideMenuChangeAction(_p: AdminFormState, fd: FormData): Promise<AdminFormState> {
  const g = await guard(MENU_APPROVER_ROLES); if ("error" in g) return { error: g.error };
  const id = text(fd, "id"); const approve = text(fd, "decision") === "approve";
  if (!UUID.test(id)) return { error: "Invalid request." };
  const { error } = await (await createClient()).rpc("decide_menu_change", { p_id: id, p_approve: approve, p_note: text(fd, "note") || null });
  return error ? fail(error, "decideMenuChange") : done(["/staff/menu", "/staff/admin/menu", "/menu", "/"], approve ? "Approved and saved to the menu." : "Rejected. The person has been told.");
}

export async function withdrawMenuChangeAction(_p: AdminFormState, fd: FormData): Promise<AdminFormState> {
  const g = await guard(MENU_PROPOSE_ROLES); if ("error" in g) return { error: g.error };
  const id = text(fd, "id"); if (!UUID.test(id)) return { error: "Invalid request." };
  const { error } = await (await createClient()).rpc("withdraw_menu_change", { p_id: id });
  return error ? fail(error, "withdrawMenuChange") : done(["/staff/menu"], "Withdrawn.");
}

// ---- Menu ---------------------------------------------------------------------------------------
export async function saveCategoryAction(_p: AdminFormState, fd: FormData): Promise<AdminFormState> {
  const g = await guard([...MENU_DIRECT_ROLES, ...MENU_PROPOSE_ROLES]); if ("error" in g) return { error: g.error };
  if (MENU_PROPOSE_ROLES.includes(g.staff.role)) {
    // Kitchen and bartender never save to the menu: the change goes to a manager, supervisor or administrator first.
    const id = text(fd, "id");
    if (id && !UUID.test(id)) return { error: "Invalid request." };
    const sort = Number(text(fd, "sort_order") || "0");
    if (!Number.isInteger(sort) || sort < -1000 || sort > 1000) return { error: "Sort order must be a whole number." };
    return propose("category", id || null, { name: text(fd, "name"), sort_order: sort, is_active: flag(fd, "is_active"), is_alcoholic: flag(fd, "is_alcoholic") });
  }
  const id = text(fd, "id"); const name = text(fd, "name"); const station = text(fd, "station");
  const sort = Number(text(fd, "sort_order") || "0");
  if (name.length < 2 || name.length > 60) return { error: "Enter a category name (2 to 60 characters)." };
  if (!STATIONS.has(station)) return { error: "Choose kitchen or bar." };
  if (!Number.isInteger(sort) || sort < -1000 || sort > 1000) return { error: "Sort order must be a whole number." };
  const row = { name, station, is_alcoholic: flag(fd, "is_alcoholic"), sort_order: sort, is_active: flag(fd, "is_active") };
  const sb = await createClient();
  const { error } = id ? (UUID.test(id) ? await sb.from("menu_categories").update(row).eq("id", id) : { error: { message: "C92: Invalid request." } })
                       : await sb.from("menu_categories").insert(row);
  return error ? fail(error, "saveCategory") : done(["/staff/admin/menu", "/staff/menu", "/menu", "/"]);
}

export async function saveItemAction(_p: AdminFormState, fd: FormData): Promise<AdminFormState> {
  const g = await guard([...MENU_DIRECT_ROLES, ...MENU_PROPOSE_ROLES]); if ("error" in g) return { error: g.error };
  const proposing = MENU_PROPOSE_ROLES.includes(g.staff.role);
  const id = text(fd, "id"); const name = text(fd, "name"); const category = text(fd, "category_id");
  const price = money(fd, "price"); const cost = money(fd, "cost_price"); const image = text(fd, "image_url");
  if (!UUID.test(category)) return { error: "Choose a category." };
  if (name.length < 2 || name.length > 100) return { error: "Enter the item name (2 to 100 characters)." };
  if (price === null || Number.isNaN(price) || price < 0 || price > 10_000_000) return { error: "Enter a valid price in MWK." };
  if (cost !== null && (Number.isNaN(cost) || cost < 0 || cost > 10_000_000)) return { error: "Enter a valid cost price, or leave it empty." };
  if (image && (!isPictureLink(image) || image.length > 500)) return { error: "Choose a photo, or use a link that starts with https://." };
  if (text(fd, "description").length > 500 || text(fd, "prep_notes").length > 300) return { error: "The description or preparation note is too long." };
  if (proposing) {
    if (id && !UUID.test(id)) return { error: "Invalid request." };
    return propose("item", id || null, {
      category_id: category, name, price, description: text(fd, "description"), image_url: image, prep_notes: text(fd, "prep_notes"),
      is_available: flag(fd, "is_available"), is_special: flag(fd, "is_special"),
    });
  }
  const row = {
    category_id: category, name, description: text(fd, "description") || null, price, cost_price: cost,
    image_url: image || null, prep_notes: text(fd, "prep_notes") || null, is_available: flag(fd, "is_available"), is_special: flag(fd, "is_special"),
  };
  const sb = await createClient();
  const { error } = id ? (UUID.test(id) ? await sb.from("menu_items").update(row).eq("id", id) : { error: { message: "C92: Invalid request." } })
                       : await sb.from("menu_items").insert(row);
  return error ? fail(error, "saveItem") : done(["/staff/admin/menu", "/staff/menu", "/menu", "/"]);
}

// ---- Tables --------------------------------------------------------------------------------------
export async function saveTableAction(_p: AdminFormState, fd: FormData): Promise<AdminFormState> {
  const g = await guard(["admin"]); if ("error" in g) return { error: g.error };
  const id = text(fd, "id"); const label = text(fd, "label"); const seats = text(fd, "seats"); const waiter = text(fd, "assigned_waiter_id");
  if (label.length < 1 || label.length > 30) return { error: "Enter the table name or number (up to 30 characters)." };
  const n = seats === "" ? null : Number(seats);
  if (n !== null && (!Number.isInteger(n) || n < 1 || n > 100)) return { error: "Seats must be a whole number from 1 to 100." };
  if (waiter && !UUID.test(waiter)) return { error: "Choose a waiter from the list." };
  const row = { label, seats: n, assigned_waiter_id: waiter || null, is_active: flag(fd, "is_active") };
  const sb = await createClient();
  const { error } = id ? (UUID.test(id) ? await sb.from("tables").update(row).eq("id", id) : { error: { message: "C92: Invalid request." } })
                       : await sb.from("tables").insert(row);
  return error ? fail(error, "saveTable") : done(["/staff/admin/tables", "/staff/tables"]);
}

// ---- Delivery areas and fees ----------------------------------------------------------------------------
export async function saveZoneAction(_p: AdminFormState, fd: FormData): Promise<AdminFormState> {
  const g = await guard(["admin"]); if ("error" in g) return { error: g.error };
  const id = text(fd, "id"); const name = text(fd, "name");
  if (name.length < 2 || name.length > 60) return { error: "Enter the area name (2 to 60 characters)." };
  const sb = await createClient();
  const row = { name, is_active: flag(fd, "is_active") };
  const { error } = id ? (UUID.test(id) ? await sb.from("delivery_zones").update(row).eq("id", id) : { error: { message: "C92: Invalid request." } })
                       : await sb.from("delivery_zones").insert(row);
  return error ? fail(error, "saveZone") : done(["/staff/admin/delivery", "/checkout"]);
}

/** A new fee is a new row, effective now. Old fees stay, so past orders and reports keep their history. */
export async function setFeeAction(_p: AdminFormState, fd: FormData): Promise<AdminFormState> {
  const g = await guard(["admin"]); if ("error" in g) return { error: g.error };
  const zone = text(fd, "zone_id"); const fee = money(fd, "fee");
  if (!UUID.test(zone)) return { error: "Choose an area." };
  if (fee === null || Number.isNaN(fee) || fee < 0 || fee > 1_000_000) return { error: "Enter a valid delivery fee in MWK (0 for free delivery)." };
  const sb = await createClient();
  const { error } = await sb.from("delivery_fees").insert({ zone_id: zone, fee });
  return error ? fail(error, "setFee") : done(["/staff/admin/delivery", "/checkout"], "New fee saved. It applies to new orders from now.");
}

// ---- Settings ---------------------------------------------------------------------------------------------
const keep = (o: Record<string, string>) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== ""));

export async function saveSettingsAction(_p: AdminFormState, fd: FormData): Promise<AdminFormState> {
  const g = await guard(["admin"]); if ("error" in g) return { error: g.error };
  const group = text(fd, "group");
  let key: string; let value: unknown;
  switch (group) {
    case "restaurant":
      key = "restaurant_info";
      value = keep({ name: text(fd, "name"), tagline: text(fd, "tagline"), address: text(fd, "address"), city: text(fd, "city"), country: text(fd, "country") });
      if (!(value as Record<string, string>).name) return { error: "Enter the restaurant name." };
      break;
    case "contact": {
      key = "contact_info";
      const phone = text(fd, "phone"); const whatsapp = text(fd, "whatsapp"); const email = text(fd, "email");
      if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return { error: "Enter a valid email address." };
      value = keep({ phone, whatsapp, email });
      break;
    }
    case "social": {
      key = "social_links";
      const links = { facebook: text(fd, "facebook"), instagram: text(fd, "instagram"), tiktok: text(fd, "tiktok"), x: text(fd, "x") };
      for (const v of Object.values(links)) if (v && !isHttps(v)) return { error: "Social links must start with https://." };
      value = keep(links);
      break;
    }
    case "hours": {
      key = "operating_hours";
      const entries: Record<string, string> = {};
      for (const line of text(fd, "hours").split("\n").map((l) => l.trim()).filter(Boolean)) {
        const i = line.indexOf(":");
        if (i < 1 || i === line.length - 1) return { error: `Write each line as "Days: hours", for example "Mon-Fri: 07:00 - 23:00". Problem: "${line.slice(0, 40)}".` };
        entries[line.slice(0, i).trim()] = line.slice(i + 1).trim();
      }
      value = entries;
      break;
    }
    case "alcohol":
      key = "alcohol_notice"; value = text(fd, "alcohol_notice");
      if (!value) return { error: "Enter the notice text." };
      break;
    case "payments":
      key = "payment_instructions";
      value = keep({ airtel_money: text(fd, "airtel_money"), tnm_mpamba: text(fd, "tnm_mpamba"), bank_transfer: text(fd, "bank_transfer") });
      break;
    case "timing": {
      key = "dine_in_payment_timing";
      const v = text(fd, "timing");
      if (v !== "after_meal" && v !== "before_meal") return { error: "Choose when dine-in guests pay." };
      value = v;
      break;
    }
    case "delay": {
      key = "delay_thresholds";
      const out: Record<string, number> = {};
      for (const k of ["pending", "received", "confirmed", "preparing", "ready", "out_for_delivery"]) {
        const n = Number(text(fd, k));
        if (!Number.isInteger(n) || n < 1 || n > 600) return { error: "Each limit must be a whole number of minutes from 1 to 600." };
        out[k] = n;
      }
      value = out;
      break;
    }
    default:
      return { error: "That request is not valid." };
  }
  const sb = await createClient();
  const { error } = await sb.from("restaurant_settings").upsert({ key, value }, { onConflict: "key" });
  return error ? fail(error, "saveSettings") : done(["/staff/admin/settings", "/", "/menu", "/staff/overview"]);
}

// ---- Banners ------------------------------------------------------------------------------------------------
export async function saveBannerAction(_p: AdminFormState, fd: FormData): Promise<AdminFormState> {
  const g = await guard(["admin"]); if ("error" in g) return { error: g.error };
  const id = text(fd, "id"); const image = text(fd, "image_url"); const cta = text(fd, "cta_url");
  const sort = Number(text(fd, "sort_order") || "0");
  if (!isPictureLink(image) || image.length > 500) return { error: "Choose a banner picture before saving." };
  if (cta && !(isHttps(cta) || /^\/[A-Za-z0-9/_-]*$/.test(cta))) return { error: "The button link must start with https:// or be a page on this site such as /menu." };
  if (!Number.isInteger(sort) || sort < -1000 || sort > 1000) return { error: "Sort order must be a whole number." };
  if (text(fd, "title").length > 100 || text(fd, "description").length > 300 || text(fd, "cta_label").length > 40) return { error: "The title, description or button text is too long." };
  const focal = (k: string): number | null | "bad" => {
    const v = text(fd, k);
    if (v === "") return null;
    const n = Number(v);
    return Number.isInteger(n) && n >= 0 && n <= 100 ? n : "bad";
  };
  const fx = focal("focal_x"); const fy = focal("focal_y");
  if (fx === "bad" || fy === "bad") return { error: "The picture focus must be between 0 and 100." };
  const row = { title: text(fd, "title") || null, description: text(fd, "description") || null, image_url: image,
    cta_label: text(fd, "cta_label") || null, cta_url: cta || null, sort_order: sort, is_active: flag(fd, "is_active"),
    focal_x: fx, focal_y: fy };
  const sb = await createClient();
  const save = (r: Record<string, unknown>) => id
    ? (UUID.test(id) ? sb.from("promotional_banners").update(r).eq("id", id) : Promise.resolve({ error: { message: "C92: Invalid request." } }))
    : sb.from("promotional_banners").insert(r);
  let { error } = await save(row);
  if (error && /focal_/.test(error.message ?? "")) {
    // Migration 015 has not been run yet: save everything except the picture focus.
    const { focal_x: _x, focal_y: _y, ...withoutFocal } = row; void _x; void _y;
    ({ error } = await save(withoutFocal));
  }
  return error ? fail(error, "saveBanner") : done(["/staff/admin/banners", "/"]);
}

// ---- Staff accounts ------------------------------------------------------------------------------------------
const PW_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789";
function tempPassword() {
  let p = ""; for (let i = 0; i < 14; i++) p += PW_CHARS[randomInt(PW_CHARS.length)];
  return `${p}-9`;
}

export async function createEmployeeAction(_p: AdminFormState, fd: FormData): Promise<AdminFormState> {
  const g = await guard(["admin"]); if ("error" in g) return { error: g.error };
  const email = text(fd, "email").toLowerCase(); const role = text(fd, "role");
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || email.length > 254) return { error: "Enter a valid email address." };
  if (!ROLE_CODES.has(role)) return { error: "Choose a role." };
  const admin = createAdminClient();
  const password = tempPassword();
  const { data, error: authErr } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (authErr || !data.user) {
    if (!/already|registered|exists/i.test(authErr?.message ?? "")) console.error("createUser failed:", authErr?.message);
    return { error: /already|registered|exists/i.test(authErr?.message ?? "") ? "That email already has an account." : "The account could not be created." };
  }
  const { error } = await admin.rpc("admin_create_employee", {
    p_actor: g.staff.id, p_id: data.user.id, p_name: text(fd, "name"), p_phone: text(fd, "phone") || null, p_role_code: role,
  });
  if (error) {
    await admin.auth.admin.deleteUser(data.user.id); // do not leave a sign-in without an employee record
    return fail(error, "createEmployee");
  }
  revalidatePath("/staff/admin/staff");
  return { ok: true, message: `Account created. Temporary password: ${password}  Give it to ${text(fd, "name")} in person.` };
}

export async function updateEmployeeAction(_p: AdminFormState, fd: FormData): Promise<AdminFormState> {
  const g = await guard(["admin"]); if ("error" in g) return { error: g.error };
  const id = text(fd, "id"); const role = text(fd, "role"); const active = flag(fd, "active");
  if (!UUID.test(id) || !ROLE_CODES.has(role)) return { error: "That request is not valid." };
  const sb = await createClient();
  const { error } = await sb.rpc("admin_set_employee", { p_id: id, p_role_code: role, p_active: active, p_name: text(fd, "name"), p_phone: text(fd, "phone") || null });
  if (error) return fail(error, "updateEmployee");
  // A deactivated person must not keep a working session: ban the sign-in as well (and lift the ban when reactivated).
  const { error: banErr } = await createAdminClient().auth.admin.updateUserById(id, { ban_duration: active ? "none" : "876000h" });
  if (banErr) console.error("ban update failed:", banErr.message);
  return done(["/staff/admin/staff"]);
}

export async function resetPasswordAction(_p: AdminFormState, fd: FormData): Promise<AdminFormState> {
  const g = await guard(["admin"]); if ("error" in g) return { error: g.error };
  const id = text(fd, "id");
  if (!UUID.test(id)) return { error: "That request is not valid." };
  const sb = await createClient();
  const { data: emp } = await sb.from("employees").select("full_name").eq("id", id).maybeSingle();
  if (!emp) return { error: "Employee not found." };
  const password = tempPassword();
  const { error } = await createAdminClient().auth.admin.updateUserById(id, { password });
  if (error) { console.error("password reset failed:", error.message); return { error: "The password could not be reset." }; }
  await createAdminClient().from("audit_logs").insert({ actor_id: g.staff.id, action: "staff.password_reset", entity: "employees", entity_id: id });
  return { ok: true, message: `New temporary password: ${password}  Give it to ${emp.full_name} in person.` };
}

// ---- Customers ---------------------------------------------------------------------------------------------------
export async function unlockCustomerAction(_p: AdminFormState, fd: FormData): Promise<AdminFormState> {
  const g = await guard(["admin"]); if ("error" in g) return { error: g.error };
  const id = text(fd, "id");
  if (!UUID.test(id)) return { error: "That request is not valid." };
  const { error } = await (await createClient()).rpc("admin_unlock_customer", { p_id: id });
  return error ? fail(error, "unlockCustomer") : done(["/staff/admin/customers"], "Account unlocked.");
}

// ---- Supervisors and managers ----------------------------------------------------------------------------------------
export async function reassignOrderAction(_p: AdminFormState, fd: FormData): Promise<AdminFormState> {
  const g = await guard(["supervisor", "manager"]); if ("error" in g) return { error: g.error };
  const order = text(fd, "orderId"); const waiter = text(fd, "waiterId");
  if (!UUID.test(order)) return { error: "That request is not valid." };
  if (!UUID.test(waiter)) return { error: "Choose a waiter." };
  const { error } = await (await createClient()).rpc("reassign_order", { p_order: order, p_waiter: waiter });
  return error ? fail(error, "reassignOrder") : done(["/staff/overview", "/staff/waiter"], "Order reassigned.");
}

export async function handleFeedbackAction(_p: AdminFormState, fd: FormData): Promise<AdminFormState> {
  const g = await guard(["supervisor", "manager"]); if ("error" in g) return { error: g.error };
  const id = text(fd, "id");
  if (!UUID.test(id)) return { error: "That request is not valid." };
  const { error } = await (await createClient()).rpc("handle_feedback", { p_id: id, p_note: text(fd, "note") });
  return error ? fail(error, "handleFeedback") : done(["/staff/overview"], "Marked as handled.");
}
