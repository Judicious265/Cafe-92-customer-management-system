import type { Metadata } from "next";
import { connection } from "next/server";
import { AutoRefresh } from "@/components/common/auto-refresh";
import { CloseSessionButton, OrderActions } from "@/components/staff/order-actions";
import { StatusBadge, type OrderStatus } from "@/components/ui/status-badge";
import { PAYMENT_LABELS, type PaymentMethod } from "@/lib/orders/checkout";
import { AccessDenied } from "@/components/staff/access-denied";
import { WAITER_ROLES, checkStaff } from "@/lib/staff/session";
import { createClient } from "@/lib/supabase/server";
import { cn, formatMWK } from "@/lib/utils";

export const metadata: Metadata = { title: "Dine-in orders" };

type Custom = { option: string };
type Order = {
  id: string; order_number: string; status: OrderStatus; customer_nickname: string; total: number | string;
  payment_method: PaymentMethod; payment_status: string; special_instructions: string | null; created_at: string;
  assigned_waiter_id: string | null; table_session_id: string | null; tables: { label: string } | null;
  order_items: { id: string; item_name: string; quantity: number; customisations: Custom[]; notes: string | null; station: "kitchen" | "bar"; status: string }[];
};

const COLUMNS: { title: string; hint: string; statuses: OrderStatus[] }[] = [
  { title: "New", hint: "Waiting to be accepted", statuses: ["pending"] },
  { title: "Accepted", hint: "Confirm with the guest, then send to the kitchen", statuses: ["received"] },
  { title: "In the kitchen or bar", hint: "Being prepared", statuses: ["confirmed", "preparing"] },
  { title: "Ready to serve", hint: "Collect and serve", statuses: ["ready"] },
  { title: "Served", hint: "Awaiting payment", statuses: ["served"] },
];

const timeFmt = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Africa/Blantyre" });

async function currentTime() {
  await connection(); // this page is always rendered per request
  return Date.now();
}

export default async function WaiterPage() {
  const access = await checkStaff(WAITER_ROLES);
  if (!access.ok) return <AccessDenied reason={access.reason} />;
  const staff = access.staff;
  const now = await currentTime();
  const sb = await createClient();

  const [ordersRes, tablesRes, sessionsRes] = await Promise.all([
    sb.from("orders")
      .select("id, order_number, status, customer_nickname, total, payment_method, payment_status, special_instructions, created_at, assigned_waiter_id, table_session_id, tables(label), order_items(id, item_name, quantity, customisations, notes, station, status)")
      .eq("type", "dine_in")
      .in("status", ["pending", "received", "confirmed", "preparing", "ready", "served"])
      .order("created_at", { ascending: true }),
    sb.from("tables").select("id, label, seats, assigned_waiter_id").eq("is_active", true).order("label"),
    sb.from("table_sessions").select("id, table_id, opened_at").is("closed_at", null),
  ]);

  const loadError = ordersRes.error || tablesRes.error || sessionsRes.error;
  const orders = (ordersRes.data ?? []) as unknown as Order[];
  const tables = tablesRes.data ?? [];
  const sessions = sessionsRes.data ?? [];

  return (
    <main>
      <AutoRefresh seconds={8} />
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h1 className="text-3xl font-semibold">Dine-in orders</h1>
        <p className="text-sm text-muted-foreground" role="status">Updates every few seconds</p>
      </div>
      {loadError && <p role="alert" className="mt-4 rounded-lg border border-danger/40 bg-danger/10 px-4 py-3 text-sm text-danger">Could not load orders. Check your connection; this page will retry.</p>}

      <section aria-labelledby="tables-h" className="mt-6">
        <h2 id="tables-h" className="text-xl font-semibold">Tables</h2>
        <ul className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-6">
          {tables.map((t) => {
            const session = sessions.find((s) => s.table_id === t.id);
            const forTable = orders.filter((o) => o.tables?.label === t.label);
            const active = forTable.length;
            const inProgress = forTable.some((o) => o.status !== "served");
            const mine = t.assigned_waiter_id === staff.id;
            return (
              <li key={t.id} className={cn("rounded-lg border p-3", mine ? "border-primary" : "border-border", session ? "bg-surface" : "bg-muted/50")}>
                <p className="font-semibold">Table {t.label}{mine && <span className="ml-2 text-xs font-normal text-primary">yours</span>}</p>
                <p className="text-sm text-muted-foreground">
                  {session ? `Open since ${timeFmt.format(new Date(session.opened_at))}` : "Free"}
                  {active > 0 && ` · ${active} order${active > 1 ? "s" : ""}`}
                </p>
                {session && !inProgress && <div className="mt-2"><CloseSessionButton sessionId={session.id} label={t.label} /></div>}
              </li>
            );
          })}
          {tables.length === 0 && <li className="text-sm text-muted-foreground">No tables yet. A manager can add them.</li>}
        </ul>
      </section>

      <div className="mt-8 grid gap-6 lg:grid-cols-5">
        {COLUMNS.map((col) => {
          const list = orders.filter((o) => col.statuses.includes(o.status));
          return (
            <section key={col.title} aria-labelledby={`col-${col.statuses[0]}`}>
              <h2 id={`col-${col.statuses[0]}`} className="text-lg font-semibold">{col.title} <span className="text-muted-foreground">({list.length})</span></h2>
              <p className="text-xs text-muted-foreground">{col.hint}</p>
              <ul className="mt-3 flex flex-col gap-3">
                {list.map((o) => {
                  const mins = Math.max(0, Math.floor((now - new Date(o.created_at).getTime()) / 60000));
                  return (
                    <li key={o.id} className={cn("rounded-lg border bg-surface p-3", o.status === "pending" ? "border-accent" : "border-border")} data-order={o.order_number}>
                      <div className="flex items-start justify-between gap-2">
                        <p className="text-lg font-semibold">Table {o.tables?.label}</p>
                        <StatusBadge status={o.status} />
                      </div>
                      <p className="font-mono text-xs">{o.order_number}</p>
                      <p className="text-sm">{o.customer_nickname} · {timeFmt.format(new Date(o.created_at))} ({mins} min ago)</p>
                      <ul className="mt-2 flex flex-col gap-1 text-sm">
                        {o.order_items.map((i) => (
                          <li key={i.id}>
                            {i.quantity} × {i.item_name}
                            {i.customisations.length > 0 && <span className="text-muted-foreground"> ({i.customisations.map((c) => c.option).join(", ")})</span>}
                            {i.notes && <span className="block italic text-muted-foreground">“{i.notes}”</span>}
                          </li>
                        ))}
                      </ul>
                      {["confirmed", "preparing", "ready"].includes(o.status) && (
                        <p className="mt-2 text-sm text-muted-foreground">
                          {(["kitchen", "bar"] as const).filter((st) => o.order_items.some((i) => i.station === st)).map((st) => {
                            const its = o.order_items.filter((i) => i.station === st);
                            const state = its.every((i) => i.status === "ready") ? "ready" : its.some((i) => i.status !== "pending") ? "preparing" : "waiting";
                            return `${st === "kitchen" ? "Kitchen" : "Bar"}: ${state}`;
                          }).join(" · ")}
                        </p>
                      )}
                      {o.special_instructions && <p className="mt-2 rounded bg-muted px-2 py-1 text-sm">Note: {o.special_instructions}</p>}
                      <p className="mt-2 text-sm">
                        {formatMWK(o.total)} · {PAYMENT_LABELS[o.payment_method]} ·{" "}
                        <span className={o.payment_status === "verified" ? "text-success" : "text-warning"}>{o.payment_status === "verified" ? "paid" : "not paid"}</span>
                      </p>
                      <OrderActions orderId={o.id} status={o.status} orderNumber={o.order_number} />
                    </li>
                  );
                })}
                {list.length === 0 && <li className="text-sm text-muted-foreground">Nothing here.</li>}
              </ul>
            </section>
          );
        })}
      </div>
    </main>
  );
}
