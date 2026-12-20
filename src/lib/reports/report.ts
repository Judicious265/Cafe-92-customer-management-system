export type Report = {
  from: string; to: string;
  totals: {
    received: number; completed: number; cancelled: number; in_progress: number; open_now: number; avg_order_value: number;
    avg_prep_minutes: number | null; avg_serve_minutes: number | null; avg_delivery_minutes: number | null;
    revenue: number; net_revenue: number; refunds: number; payments: number; unpaid_served: number;
  };
  by_type: Record<string, number>;
  daily: { day: string; orders: number; revenue: number; new_customers: number }[];
  hours: number[];
  meals: { name: string; quantity: number; revenue: number }[];
  drinks: { name: string; quantity: number; revenue: number }[];
  categories: { category: string; quantity: number; revenue: number }[];
  customers: { new_customers: number; ordering_customers: number; returning_customers: number; repeat_in_period: number };
  waiters: { id: string; name: string; orders: number; served: number; sales: number; avg_serve_minutes: number | null }[];
  riders: { id: string; name: string; assigned: number; delivered: number; failed: number; avg_minutes: number | null }[];
  payments: { by_method: { method: string; amount: number; count: number }[]; failed: number; waiting_amount: number; waiting_count: number };
  feedback: { count: number; average: number | null; complaints: number };
};

export const METHOD_LABEL: Record<string, string> = { cash: "Cash", airtel_money: "Airtel Money", tnm_mpamba: "TNM Mpamba", bank_transfer: "Bank transfer" };
export const TYPE_LABEL: Record<string, string> = { dine_in: "Dine-in", delivery: "Delivery" };

export const SECTIONS = ["summary", "daily", "hours", "meals", "drinks", "categories", "waiters", "riders", "payments"] as const;
export type Section = (typeof SECTIONS)[number];

/** Header and rows for one CSV export. Money is plain numbers in MWK so spreadsheets can add it up. */
export function sectionTable(r: Report, section: Section): { header: string[]; rows: unknown[][] } {
  const t = r.totals;
  switch (section) {
    case "summary": return { header: ["Measure", "Value"], rows: [
      ["From", r.from], ["To", r.to], ["Orders received", t.received], ["Orders completed", t.completed], ["Orders cancelled", t.cancelled],
      ["Open now", t.open_now], ["Revenue (MWK)", t.revenue], ["Refunds (MWK)", t.refunds], ["Net revenue (MWK)", t.net_revenue], ["Confirmed payments", t.payments],
      ["Average order value (MWK)", t.avg_order_value], ["Average preparation (minutes)", t.avg_prep_minutes], ["Average time to serve (minutes)", t.avg_serve_minutes],
      ["Average delivery (minutes)", t.avg_delivery_minutes], ["Dine-in orders", r.by_type.dine_in ?? 0], ["Delivery orders", r.by_type.delivery ?? 0],
      ["New customers", r.customers.new_customers], ["Customers who ordered", r.customers.ordering_customers], ["Returning customers", r.customers.returning_customers],
      ["Average rating", r.feedback.average], ["Complaints", r.feedback.complaints]] };
    case "daily": return { header: ["Date", "Orders", "Revenue (MWK)", "New customers"], rows: r.daily.map((d) => [d.day, d.orders, d.revenue, d.new_customers]) };
    case "hours": return { header: ["Hour", "Orders"], rows: r.hours.map((n, h) => [`${String(h).padStart(2, "0")}:00`, n]) };
    case "meals": return { header: ["Meal", "Quantity", "Revenue (MWK)"], rows: r.meals.map((m) => [m.name, m.quantity, m.revenue]) };
    case "drinks": return { header: ["Drink", "Quantity", "Revenue (MWK)"], rows: r.drinks.map((m) => [m.name, m.quantity, m.revenue]) };
    case "categories": return { header: ["Category", "Quantity", "Revenue (MWK)"], rows: r.categories.map((c) => [c.category, c.quantity, c.revenue]) };
    case "waiters": return { header: ["Waiter", "Orders", "Served", "Sales (MWK)", "Average minutes to serve"], rows: r.waiters.map((w) => [w.name, w.orders, w.served, w.sales, w.avg_serve_minutes]) };
    case "riders": return { header: ["Rider", "Assigned", "Delivered", "Failed", "Average minutes"], rows: r.riders.map((d) => [d.name, d.assigned, d.delivered, d.failed, d.avg_minutes]) };
    case "payments": return { header: ["Method", "Amount (MWK)", "Payments"], rows: r.payments.by_method.map((m) => [METHOD_LABEL[m.method] ?? m.method, m.amount, m.count]) };
  }
}
