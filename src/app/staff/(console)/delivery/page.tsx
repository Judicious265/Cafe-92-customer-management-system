import type { Metadata } from "next";
import { connection } from "next/server";
import { AutoRefresh } from "@/components/common/auto-refresh";
import { AccessDenied } from "@/components/staff/access-denied";
import { AssignRider, DeliveryOrderSteps, type RiderChoice } from "@/components/staff/delivery-actions";
import { DeliveryPin } from "@/components/location/delivery-pin";
import { StatusBadge, type OrderStatus } from "@/components/ui/status-badge";
import type { DeliveryLocation } from "@/lib/orders/location";
import { DELIVERY_ADMIN_ROLES, checkStaff } from "@/lib/staff/session";
import { createClient } from "@/lib/supabase/server";
import { formatMWK } from "@/lib/utils";

export const metadata: Metadata = { title: "Deliveries" };

type Assignment = { id: string; status: string; rider_id: string; rider_name: string; rider_phone: string | null; note: string | null; picked_up_at: string | null };
type Row = {
  id: string; order_number: string; status: OrderStatus; created_at: string; zone: string | null; address: string; landmark: string | null;
  instructions: string | null; location: DeliveryLocation | null; phone: string; customer: string; total: number; payment_method: string; payment_status: string; item_count: number;
  assignment: Assignment | null;
};
type Board = { orders: Row[]; riders: (RiderChoice & { phone: string | null })[]; delivered: { id: string; order_number: string; rider_name: string | null; delivered_at: string | null }[] };

const timeFmt = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Africa/Blantyre" });
const ASSIGNMENT_TEXT: Record<string, string> = {
  assigned: "waiting for the rider to accept", accepted: "accepted", picked_up: "collected, on the way",
  failed: "delivery failed", reassigned: "reassigned",
};

const GROUPS = [
  { key: "new", title: "New orders", hint: "Accept and confirm", match: (s: string) => s === "pending" || s === "received" },
  { key: "kitchen", title: "Being prepared", hint: "Assign a rider now so they are ready", match: (s: string) => s === "confirmed" || s === "preparing" },
  { key: "ready", title: "Ready for collection", hint: "A rider needs to collect these", match: (s: string) => s === "ready" },
  { key: "way", title: "On the way", hint: "With a rider", match: (s: string) => s === "out_for_delivery" },
] as const;

export default async function DeliveryPage() {
  const access = await checkStaff(DELIVERY_ADMIN_ROLES);
  if (!access.ok) return <AccessDenied reason={access.reason} />;
  await connection();
  const sb = await createClient();
  const { data, error } = await sb.rpc("delivery_board");
  const board = (data as Board | null) ?? { orders: [], riders: [], delivered: [] };

  return (
    <main>
      <AutoRefresh seconds={8} />
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h1 className="text-3xl font-semibold">Deliveries</h1>
        <p className="text-sm text-muted-foreground" role="status">Updates every few seconds</p>
      </div>
      {error && <p role="alert" className="mt-4 rounded-lg border border-danger/40 bg-danger/10 px-4 py-3 text-sm text-danger">Could not load deliveries. This page will retry.</p>}

      <section aria-labelledby="riders-h" className="mt-4 rounded-lg border border-border bg-surface p-4">
        <h2 id="riders-h" className="text-lg font-semibold">Riders on duty</h2>
        {board.riders.length === 0 ? <p className="mt-1 text-sm text-muted-foreground">No active delivery riders yet.</p> : (
          <ul className="mt-2 flex flex-wrap gap-x-6 gap-y-1 text-sm">
            {board.riders.map((r) => <li key={r.id}>{r.name} · {r.active_jobs} active{r.phone ? ` · ${r.phone}` : ""}</li>)}
          </ul>
        )}
      </section>

      <div className="mt-6 grid gap-6 lg:grid-cols-4">
        {GROUPS.map((g) => {
          const list = board.orders.filter((o) => g.match(o.status));
          return (
            <section key={g.key} aria-labelledby={`dl-${g.key}`}>
              <h2 id={`dl-${g.key}`} className="text-xl font-semibold">{g.title} <span className="text-muted-foreground">({list.length})</span></h2>
              <p className="text-xs text-muted-foreground">{g.hint}</p>
              <ul className="mt-3 flex flex-col gap-3">
                {list.map((o) => {
                  const live = o.assignment && ["assigned", "accepted", "picked_up"].includes(o.assignment.status) ? o.assignment : null;
                  const canAssign = ["confirmed", "preparing", "ready"].includes(o.status) || (o.status === "out_for_delivery" && !live);
                  return (
                    <li key={o.id} data-order={o.order_number} className="rounded-lg border-2 border-border bg-surface p-4">
                      <div className="flex items-start justify-between gap-2">
                        <p className="font-mono text-sm font-semibold">{o.order_number}</p>
                        <StatusBadge status={o.status} />
                      </div>
                      <p className="mt-1 text-xs text-muted-foreground">{timeFmt.format(new Date(o.created_at))} · {o.item_count} item{o.item_count === 1 ? "" : "s"} · {formatMWK(o.total)} · {o.payment_method.replace("_", " ")}{o.payment_status === "verified" ? " (paid)" : ""}</p>
                      <p className="mt-2 text-sm"><strong>{o.zone}</strong>: {o.address}{o.landmark ? ` (near ${o.landmark})` : ""}</p>
                      <p className="text-sm">{o.customer} · <a className="underline" href={`tel:${o.phone}`}>{o.phone}</a></p>
                      {o.instructions && <p className="text-sm italic">“{o.instructions}”</p>}
                      <DeliveryPin location={o.location} area={o.zone} orderNumber={o.order_number} />
                      {o.assignment && (
                        <p className="mt-2 rounded bg-muted px-2 py-1 text-sm" data-assignment={o.assignment.status}>
                          Rider: <strong>{o.assignment.rider_name}</strong> ({ASSIGNMENT_TEXT[o.assignment.status] ?? o.assignment.status})
                          {o.assignment.status === "failed" && o.assignment.note ? `: ${o.assignment.note}` : ""}
                        </p>
                      )}
                      <DeliveryOrderSteps orderId={o.id} orderNumber={o.order_number} status={o.status} />
                      {canAssign && !(live?.status === "picked_up") && (
                        <AssignRider orderId={o.id} orderNumber={o.order_number} riders={board.riders} currentRiderId={live?.rider_id} />
                      )}
                    </li>
                  );
                })}
              </ul>
            </section>
          );
        })}
      </div>

      <section aria-labelledby="dl-done" className="mt-8">
        <h2 id="dl-done" className="text-xl font-semibold">Delivered, waiting to be completed <span className="text-muted-foreground">({board.delivered.length})</span></h2>
        <ul className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {board.delivered.map((d) => (
            <li key={d.id} data-order={d.order_number} className="rounded-lg border border-border bg-surface p-4">
              <p className="font-mono text-sm font-semibold">{d.order_number}</p>
              <p className="text-sm text-muted-foreground">Delivered{d.delivered_at ? ` at ${timeFmt.format(new Date(d.delivered_at))}` : ""}{d.rider_name ? ` by ${d.rider_name}` : ""}</p>
              <DeliveryOrderSteps orderId={d.id} orderNumber={d.order_number} status="delivered" />
            </li>
          ))}
        </ul>
      </section>
    </main>
  );
}
