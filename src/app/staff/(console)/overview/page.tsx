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

type Stage = { count: number; oldest_minutes?: number; late?: number };
const STAGES: [string, string][] = [
  ["pending", "Waiting for a waiter"], ["awaiting_preparation", "Awaiting preparation"], ["preparing", "Being prepared"],
  ["ready_to_serve", "Ready to serve"], ["awaiting_delivery", "Awaiting delivery"], ["on_the_way", "On the way"], ["completed_today", "Completed today"],
];

const LABELS: Record<string, string> = { pending: "New", received: "Accepted", confirmed: "Confirmed", preparing: "Preparing", ready: "Ready", out_for_delivery: "Out for delivery" };
const time = new Intl.DateTimeFormat("en-GB", { timeStyle: "short", timeZone: "Africa/Blantyre" });

const TONE: Record<string, string> = {
  pending: "border-t-accent-2", received: "border-t-accent-2", confirmed: "border-t-accent-2",
  preparing: "border-t-accent", ready: "border-t-accent-3", out_for_delivery: "border-t-primary",
};

function Section({ id, title, children }: { id: string; title: string; children: React.ReactNode }) {
  return <section aria-labelledby={id} className="rounded-xl border border-border bg-surface p-4 shadow-sm sm:p-5"><h2 id={id} className="mb-3 text-lg font-semibold">{title}</h2>{children}</section>;
}

function Stat({ label, value, unit }: { label: string; value: React.ReactNode; unit?: string }) {
  return <div className="rounded-lg bg-muted/60 px-3 py-2"><dt className="text-xs text-muted-foreground">{label}</dt><dd className="text-xl font-semibold">{value}{unit && <span className="ml-1 text-sm font-normal text-muted-foreground">{unit}</span>}</dd></div>;
}

export default async function OverviewPage() {
  const access = await checkStaff(OVERVIEW_ROLES);
  if (!access.ok) return <AccessDenied reason={access.reason} />;
  await connection();
  const sb = await createClient();
  const [{ data, error }, stagesRes] = await Promise.all([sb.rpc("ops_overview"), sb.rpc("stage_summary")]);
  const stages = (stagesRes.error ? null : stagesRes.data) as (Record<string, Stage> & { delayed?: number }) | null;   // optional: older databases lack migration 016
  if (error || !data) return <main><h1 className="text-3xl font-semibold">Operations overview</h1><p role="alert" className="mt-4 text-danger">Could not load the overview.</p></main>;
  const o = data as Overview;
  const canAct = access.staff.role === "supervisor" || access.staff.role === "manager";
  const waiterOptions = o.waiters.map((w) => ({ value: w.id, label: w.name }));

  return (
    <main className="flex flex-col gap-6">
      <AutoRefresh seconds={20} />
      <h1 className="text-3xl font-semibold">Operations overview</h1>
      <Section id="ov-counts" title="Orders in progress">
        <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
          {Object.entries(LABELS).map(([k, label]) => (
            <li key={k} data-count={k} className={`rounded-lg border border-border border-t-4 bg-background px-4 py-3 ${TONE[k] ?? ""}`}><p className="text-3xl font-semibold">{o.counts[k] ?? 0}</p><p className="text-sm text-muted-foreground">{label}</p></li>
          ))}
        </ul>
      </Section>
      {stages && (
        <Section id="ov-stages" title="Where every order is right now">
          <ul className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-7">
            {STAGES.map(([k, label]) => {
              const st = stages[k]; if (!st) return null;
              const late = st.late ?? 0;
              return (
                <li key={k} data-stage={k} className={`rounded-lg border bg-background px-3 py-3 ${late > 0 ? "border-warning" : "border-border"}`}>
                  <p className="text-3xl font-semibold">{st.count}</p>
                  <p className="text-sm text-muted-foreground">{label}</p>
                  {k !== "completed_today" && st.count > 0 && <p className={`mt-1 text-xs ${late > 0 ? "font-semibold text-danger" : "text-muted-foreground"}`}>{late > 0 ? `${late} late · ` : ""}oldest {st.oldest_minutes ?? 0} min</p>}
                </li>
              );
            })}
          </ul>
        </Section>
      )}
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
          <div className="overflow-x-auto"><table className="w-full min-w-[20rem] text-sm"><caption className="sr-only">Waiter performance today</caption>
            <thead><tr className="border-b border-border text-left"><th scope="col" className="p-1">Waiter</th><th scope="col" className="p-1">Open orders</th><th scope="col" className="p-1">Served</th><th scope="col" className="p-1">Avg minutes to serve</th></tr></thead>
            <tbody>{o.waiters.map((w) => <tr key={w.id} data-waiter={w.name}><th scope="row" className="p-1 text-left font-normal">{w.name}</th><td className="p-1">{w.active_orders}</td><td className="p-1">{w.served_today}</td><td className="p-1">{w.avg_serve_minutes ?? "–"}</td></tr>)}</tbody></table></div>
          {o.waiters.length === 0 && <p className="text-muted-foreground">No active waiters.</p>}
        </Section>
        <Section id="ov-stations" title="Kitchen and bar">
          <p>Kitchen items waiting: <strong data-station="kitchen" className="text-xl">{o.stations.kitchen ?? 0}</strong></p>
          <p className="mt-1">Bar items waiting: <strong data-station="bar" className="text-xl">{o.stations.bar ?? 0}</strong></p>
        </Section>
        <Section id="ov-deliv" title="Deliveries today">
          <dl className="grid grid-cols-2 gap-2">
            <Stat label="Active" value={o.deliveries.active} />
            <Stat label="Without a rider" value={o.deliveries.unassigned} />
            <Stat label="Delivered today" value={o.deliveries.delivered_today} />
            <Stat label="Failed" value={o.deliveries.failed_today} />
            <Stat label="Average delivery time" value={o.deliveries.avg_delivery_minutes ?? "–"} unit="min" />
          </dl>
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
