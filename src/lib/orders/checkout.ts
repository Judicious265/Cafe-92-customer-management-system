// Parses and validates the checkout form on the server. Pure (no I/O) so it is unit-tested.
// The result is only a REQUEST: prices, availability and fees are decided by the database.
import { MAX_LINES, MAX_NOTE, MAX_QTY } from "../cart/cart.ts";
import { normalizeMalawiPhone } from "../auth/phone.ts";
import { parseLocationFields } from "./location.ts";

export const PAYMENT_METHODS = ["cash", "airtel_money", "tnm_mpamba", "bank_transfer"] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export const PAYMENT_LABELS: Record<PaymentMethod, string> = {
  cash: "Cash",
  airtel_money: "Airtel Money",
  tnm_mpamba: "TNM Mpamba",
  bank_transfer: "Bank transfer",
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KEY = /^[A-Za-z0-9_-]{8,100}$/;

export type CheckoutRequest = {
  idempotency_key: string;
  type: "delivery" | "dine_in";
  payment_method: PaymentMethod;
  special_instructions: string | null;
  age_confirmed: boolean;
  items: { menu_item_id: string; quantity: number; option_ids: string[]; notes: string | null }[];
  table_token?: string;
  delivery_zone_id?: string;
  delivery_address?: string;
  delivery_landmark?: string | null;
  delivery_instructions?: string | null;
  delivery_phone?: string;
  location?: { source: string; confirmed: true; latitude: number | null; longitude: number | null; area: string | null; resolved_address: string | null; google_maps_url: string | null; accuracy_m: number | null };
};

export type ParseResult =
  | { ok: true; data: CheckoutRequest }
  | { ok: false; error: string; fieldErrors: Record<string, string> };

export function parseCheckout(get: (key: string) => string): ParseResult {
  const fieldErrors: Record<string, string> = {};
  const bad = (error: string): ParseResult => ({ ok: false, error, fieldErrors });
  const text = (k: string) => get(k).trim();

  const key = text("idempotencyKey");
  if (!KEY.test(key)) return bad("Something went wrong with the form. Please reload the page and try again.");

  // cart
  let cart: unknown;
  try { cart = JSON.parse(get("cart") || "[]"); } catch { return bad("Your cart could not be read. Please review it and try again."); }
  if (!Array.isArray(cart) || cart.length === 0) return bad("Your cart is empty.");
  if (cart.length > MAX_LINES) return bad("Too many different items in one order.");
  const items: CheckoutRequest["items"] = [];
  for (const raw of cart) {
    const r = (raw ?? {}) as Record<string, unknown>;
    const quantity = Number(r.quantity);
    const optionIds = Array.isArray(r.optionIds) ? r.optionIds : [];
    const notes = typeof r.notes === "string" ? r.notes.trim().slice(0, MAX_NOTE) : "";
    if (typeof r.itemId !== "string" || !UUID.test(r.itemId) || !Number.isInteger(quantity) || quantity < 1 || quantity > MAX_QTY
        || !optionIds.every((o) => typeof o === "string" && UUID.test(o))) {
      return bad("Your cart has an invalid item. Please review it and try again.");
    }
    items.push({ menu_item_id: r.itemId, quantity, option_ids: optionIds as string[], notes: notes || null });
  }

  const payment = text("paymentMethod");
  if (!(PAYMENT_METHODS as readonly string[]).includes(payment)) fieldErrors.paymentMethod = "Choose how you will pay.";

  const special = text("special");
  if (special.length > 500) fieldErrors.special = "Keep this under 500 characters.";

  const type = text("type");
  if (type !== "delivery" && type !== "dine_in") return bad("Choose dine-in or delivery.");

  const data: CheckoutRequest = {
    idempotency_key: key,
    type,
    payment_method: payment as PaymentMethod,
    special_instructions: special || null,
    age_confirmed: get("ageConfirmed") === "on",
    items,
  };

  if (type === "dine_in") {
    const token = text("tableToken");
    if (!token || token.length > 100) fieldErrors.tableToken = "Scan the QR code on your table again.";
    data.table_token = token;
  } else {
    const zone = text("zoneId");
    if (!UUID.test(zone)) fieldErrors.zoneId = "Choose your delivery area.";
    data.delivery_zone_id = zone;
    const address = text("address");
    // A confirmed map pin is the main reference; written directions are then optional extra help.
    const loc = parseLocationFields(get, address.length >= 5);
    if (!loc.ok) fieldErrors.location = loc.error; else data.location = loc.location;
    const hasPin = loc.ok && loc.location.latitude !== null;
    if (address.length > 300) fieldErrors.address = "Keep this under 300 characters.";
    else if (address && address.length < 5) fieldErrors.address = "Please add a little more detail, e.g. house number and area.";
    else if (!address && !hasPin) fieldErrors.address = "Describe where to deliver (house, area and landmark) so the rider can find you.";
    data.delivery_address = address;
    const area = text("area");
    if (area.length > 100) fieldErrors.area = "Keep this under 100 characters.";
    const landmark = text("landmark");
    if (landmark.length > 200) fieldErrors.landmark = "Keep this under 200 characters.";
    data.delivery_landmark = landmark || null;
    const instr = text("deliveryInstructions");
    if (instr.length > 300) fieldErrors.deliveryInstructions = "Keep this under 300 characters.";
    data.delivery_instructions = instr || null;
    const phone = normalizeMalawiPhone(text("phone"));
    if (!phone) fieldErrors.phone = "Enter a Malawi mobile number the rider can call, e.g. 0991 234 567.";
    data.delivery_phone = phone ?? "";
  }

  if (Object.keys(fieldErrors).length) return { ok: false, error: "Please check the highlighted fields.", fieldErrors };
  return { ok: true, data };
}

/** Maps a database error to something safe to show. Our own messages are prefixed "C92: " in SQL. */
export function friendlyOrderError(message: string | undefined): string {
  if (message?.startsWith("C92: ")) return message.slice(5);
  return "We could not place your order right now. Nothing was charged. Please try again in a moment.";
}
