import type { Metadata } from "next";
import { connection } from "next/server";
import { AccessDenied } from "@/components/staff/access-denied";
import { AdminForm } from "@/components/staff/admin-form";
import { AutoRefresh } from "@/components/common/auto-refresh";
import { handleFeedbackAction, reassignOrderAction } from "@/lib/staff/admin-actions";
import { OVERVIEW_ROLES, checkStaff } from "@/lib/staff/session";
import { createClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Operations overview" };

type Delayed = { id: string; order_number: string; status: string; type: string; table: string | null; minutes: number; limit: number; waiter: string | null; waiter_id: string | null };
type Waiter = { id: string; name: string; active_orders: number; served_today: number; avg_serve_minutes: number | null };
type Complaint = { id: string; rating: number; comment: string | null; created_at: string; order_number: string | null; customer: string | null; handled: boolean; handling_note: string | null };
type Overview = {
  counts: Record<string, number>; delayed: Delayed[]; waiters: Waiter[]; stations: Record<string, number>;
  deliveries: { active: number; delivered_today: number; avg_delivery_minutes: number | null; failed_today: number; unassigned: number };
  activity: { id: number; at: string; order_number: string; to_status: string; by: string; note: string | null }[];
  feedback: { count: number; average: number | null; complaints: number }; complaints: Complaint[];
};

const LABELS: Record<string, string> = { pending: "New", received: "Accepted", confirmed: "Confirmed", preparing: "Preparing", ready: "Ready", out_for_delivery: "Out for delivery" };
const time = new Intl.DateTimeFormat("en-GB", { timeStyle: "short", timeZone: "Africa/Blantyre" });

function Section({ id, title, children }: { id: string; title: string; children: React.ReactNode }) {
  return <section aria-labelledby={id} className="rounded-lg border border-border bg-surface p-4"><h2 id={id} className="mb-3 text-lg font-semibold">{title}</h2>{children}</section>;
}

export default async function OverviewPage() {
  const access = await checkStaff(OVERVIEW_ROLES);
  if (!access.ok) return <AccessDenied reason={access.reason} />;
  await connection();
  const { data, error } = await (await createClient()).rpc("ops_overview");
  if (error || !data) return <main><h1 className="text-3xl font-semibold">Operations overview</h1><p role="alert" className="mt-4 text-danger">Could not load the overview.</p></main>;
  const o = data as Overview;
  const canAct = access.staff.role === "supervisor" || access.staff.role === "manager";
  const waiterOptions = o.waiters.map((w) => ({ value: w.id, label: w.name }));

  return (
    <main className="flex flex-col gap-6">
      <AutoRefresh seconds={20} />
      <h1 className="text-3xl font-semibold">Operations overview</h1>
      <Section id="ov-counts" title="Orders in progress">
        <ul className="flex flex-wrap gap-3">
          {Object.entries(LABELS).map(([k, label]) => (
            <li key={k} data-count={k} className="min-w-28 rounded-lg border border-border bg-background px-4 py-2"><p className="text-2xl font-semibold">{o.counts[k] ?? 0}</p><p className="text-sm text-muted-foreground">{label}</p></li>
          ))}
        </ul>
      </Section>
      <Section id="ov-delayed" title={`Delayed orders (${o.delayed.length})`}>
        {o.delayed.length === 0 ? <p className="text-muted-foreground">Nothing is running late.</p> : (
          <ul className="flex flex-col gap-3">
            {o.delayed.map((d) => (
              <li key={d.id} data-delayed={d.order_number} className="rounded-lg border border-warning/50 p-3">
                <p><strong>{d.order_number}</strong> · {d.type === "dine_in" ? `Table ${d.table ?? "?"}` : "Delivery"} · {LABELS[d.status] ?? d.status} for {d.minutes} min (limit {d.limit}) · Waiter: {d.waiter ?? "none"}</p>
                {canAct && d.type === "dine_in" && waiterOptions.length > 0 && (
                  <div className="mt-2"><AdminForm action={reassignOrderAction} hidden={{ orderId: d.id }} submitLabel="Reassign" variant="outline" idPrefix={`re-${d.id}`} ariaLabel={`Reassign ${d.order_number}`}
                    fields={[{ name: "waiterId", label: "Waiter", type: "select", required: true, defaultValue: d.waiter_id ?? "", options: waiterOptions }]} /></div>
                )}
              </li>
            ))}
          </ul>
        )}
      </Section>
      <div className="grid gap-6 lg:grid-cols-2">
        <Section id="ov-waiters" title="Waiters today">
          <table className="w-full text-sm"><caption className="sr-only">Waiter performance today</caption>
            <thead><tr className="text-left"><th scope="col" className="p-1">Waiter</th><th scope="col" className="p-1">Open orders</th><th scope="col" className="p-1">Served</th><th scope="col" className="p-1">Avg minutes to serve</th></tr></thead>
            <tbody>{o.waiters.map((w) => <tr key={w.id} data-waiter={w.name}><th scope="row" className="p-1 text-left font-normal">{w.name}</th><td className="p-1">{w.active_orders}</td><td className="p-1">{w.served_today}</td><td className="p-1">{w.avg_serve_minutes ?? "–"}</td></tr>)}</tbody></table>
          {o.waiters.length === 0 && <p className="text-muted-foreground">No active waiters.</p>}
        </Section>
        <Section id="ov-stations" title="Kitchen and bar">
          <p>Kitchen items waiting: <strong data-station="kitchen">{o.stations.kitchen ?? 0}</strong></p>
          <p>Bar items waiting: <strong data-station="bar">{o.stations.bar ?? 0}</strong></p>
        </Section>
        <Section id="ov-deliv" title="Deliveries today">
          <p>Active: <strong>{o.deliveries.active}</strong> · Without a rider: <strong>{o.deliveries.unassigned}</strong></p>
          <p>Delivered today: <strong>{o.deliveries.delivered_today}</strong> · Failed: <strong>{o.deliveries.failed_today}</strong></p>
          <p>Average delivery time: <strong>{o.deliveries.avg_delivery_minutes ?? "–"}</strong> min</p>
        </Section>
        <Section id="ov-fb" title="Customer feedback (30 days)">
          <p>{o.feedback.count} rating{o.feedback.count === 1 ? "" : "s"} · average <strong>{o.feedback.average ?? "–"}</strong> · {o.feedback.complaints} complaint{o.feedback.complaints === 1 ? "" : "s"}</p>
        </Section>
      </div>
      <Section id="ov-complaints" title="Complaints">
        {o.complaints.length === 0 ? <p className="text-muted-foreground">No complaints.</p> : (
          <ul className="flex flex-col gap-3">
            {o.complaints.map((c) => (
              <li key={c.id} data-complaint={c.order_number ?? c.id} className="rounded-lg border border-border p-3">
                <p><strong>{c.rating}/5</strong> · {c.order_number ?? "order"} · {c.customer ?? "customer"}{c.handled ? " · handled" : ""}</p>
                {c.comment && <p className="mt-1 text-sm">“{c.comment}”</p>}
                {c.handled ? c.handling_note && <p className="mt-1 text-sm text-muted-foreground">Note: {c.handling_note}</p> : canAct && (
                  <div className="mt-2"><AdminForm action={handleFeedbackAction} hidden={{ id: c.id }} submitLabel="Mark handled" variant="outline" idPrefix={`fb-${c.id}`} ariaLabel={`Handle complaint ${c.order_number ?? ""}`}
                    fields={[{ name: "note", label: "What was done", type: "textarea", maxLength: 300 }]} /></div>
                )}
              </li>
            ))}
          </ul>
        )}
      </Section>
      <Section id="ov-activity" title="Recent activity">
        <ol className="flex flex-col divide-y divide-border text-sm">
          {o.activity.map((a) => <li key={a.id} className="py-1"><span className="text-muted-foreground">{time.format(new Date(a.at))}</span> · {a.order_number} → {a.to_status.replaceAll("_", " ")} · {a.by}{a.note ? ` · ${a.note}` : ""}</li>)}
        </ol>
      </Section>
    </main>
  );
}
