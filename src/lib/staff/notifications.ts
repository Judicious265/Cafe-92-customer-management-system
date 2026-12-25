export type StaffNotification = {
  id: string; kind: string; order_id: string | null; order_number: string | null;
  payload: Record<string, unknown>; created_at: string; acknowledged_at: string | null;
};
export type NotificationList = { unread: number; items: StaffNotification[] };

const str = (v: unknown) => (typeof v === "string" ? v : "");
const where = (p: Record<string, unknown>) => (p.type === "dine_in" ? (p.table ? ` · Table ${str(p.table)}` : " · Dine-in") : p.type ? " · Delivery" : "");

/** Plain-language text and the page to open, for one notification and the role viewing it. */
export function describeNotification(n: StaffNotification, role: string): { text: string; href: string } {
  const p = n.payload ?? {};
  const no = n.order_number ?? "an order";
  const home = role === "kitchen" ? "/staff/kitchen" : role === "bartender" ? "/staff/bar" : role === "delivery" ? "/staff/rider"
    : role === "finance" ? "/staff/finance" : role === "waiter" ? "/staff/waiter" : "/staff/delivery";
  switch (n.kind) {
    case "new_order": return { text: `New order ${no}${where(p)}`, href: p.type === "dine_in" && role !== "supervisor" ? "/staff/waiter" : home };
    case "waiter_assignment": return { text: `Order ${no} was assigned to you`, href: "/staff/waiter" };
    case "kitchen_order": return { text: `Kitchen: order ${no} · ${Number(p.item_lines) || 1} ${Number(p.item_lines) === 1 ? "line" : "lines"}`, href: "/staff/kitchen" };
    case "bar_order": return { text: `Bar: order ${no} · ${Number(p.item_lines) || 1} ${Number(p.item_lines) === 1 ? "line" : "lines"}`, href: "/staff/bar" };
    case "ready_for_serving":
      if (p.partial) return { text: `${p.station === "bar" ? "Drinks" : "Food"} for order ${no} ready to serve${p.table ? ` · Table ${str(p.table)}` : ""} (${p.waiting_for === "bar" ? "drinks" : "food"} still coming)`, href: "/staff/waiter" };
      return { text: `Order ${no} is ready to serve${p.table ? ` · Table ${str(p.table)}` : ""}`, href: "/staff/waiter" };
    case "menu_change_pending": return { text: `Menu change to approve: ${str(p.title)} (from ${str(p.by) || "staff"})`, href: "/staff/menu" };
    case "menu_change_decided": return { text: `${p.approved ? "Approved" : "Rejected"}: ${str(p.title)}${p.note ? ` — ${str(p.note)}` : ""}`, href: "/staff/menu" };
    case "order_delayed": return { text: `Late: order ${no} has been "${str(p.status).replace(/_/g, " ")}" for ${Number(p.minutes) || "?"} min (limit ${Number(p.limit) || "?"})${p.table ? ` · Table ${str(p.table)}` : ""}`, href: "/staff/overview" };
    case "ready_for_collection": return { text: `Order ${no} is ready for a rider`, href: "/staff/delivery" };
    case "delivery_assignment": {
      const e = str(p.event);
      if (e === "assigned") return { text: `Delivery ${no} was given to you`, href: "/staff/rider" };
      if (e === "removed") return { text: `Delivery ${no} was taken off you`, href: "/staff/rider" };
      if (e === "accepted") return { text: `Rider accepted delivery ${no}`, href: "/staff/delivery" };
      if (e === "declined") return { text: `Rider declined delivery ${no}${p.reason ? `: ${str(p.reason)}` : ""}`, href: "/staff/delivery" };
      if (e === "failed") return { text: `Delivery ${no} failed${p.reason ? `: ${str(p.reason)}` : ""}`, href: "/staff/delivery" };
      return { text: `Delivery update for ${no}`, href: home };
    }
    case "delivery_completed": return { text: `Order ${no} was delivered`, href: "/staff/delivery" };
    case "payment_confirmed":
      return str(p.event) === "awaiting_verification"
        ? { text: `Payment for ${no} needs checking`, href: "/staff/finance" }
        : { text: `Payment for ${no} was confirmed`, href: role === "waiter" ? "/staff/waiter" : home };
    case "order_cancelled": return { text: `Order ${no} was cancelled`, href: home };
    default: return { text: `Update on ${no}`, href: home };
  }
}
