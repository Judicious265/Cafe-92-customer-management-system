import type { Metadata } from "next";
import { connection } from "next/server";
import { AutoRefresh } from "@/components/common/auto-refresh";
import { AccessDenied } from "@/components/staff/access-denied";
import { DeliveryPin } from "@/components/location/delivery-pin";
import { RiderJobActions } from "@/components/staff/delivery-actions";
import type { DeliveryLocation } from "@/lib/orders/location";
import { RIDER_ROLES, checkStaff } from "@/lib/staff/session";
import { createClient } from "@/lib/supabase/server";
import { formatMWK } from "@/lib/utils";

export const metadata: Metadata = { title: "My deliveries" };

type Job = {
  assignment_id: string; assignment_status: string; assigned_at: string; picked_up_at: string | null; delivered_at: string | null;
  order_number: string; order_status: string; customer: string; phone: string; zone: string | null; address: string; landmark: string | null;
  instructions: string | null; location: DeliveryLocation | null; total: number; payment_method: string; payment_status: string; items: { name: string; quantity: number }[];
};

const timeFmt = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Africa/Blantyre" });
const STATUS_TEXT: Record<string, string> = { assigned: "New: please accept", accepted: "Accepted", picked_up: "On the way", delivered: "Delivered" };

export default async function RiderPage() {
  const access = await checkStaff(RIDER_ROLES);
  if (!access.ok) return <AccessDenied reason={access.reason} />;
  await connection();
  const sb = await createClient();
  const { data, error } = await sb.rpc("rider_jobs");
  const jobs = (data as Job[] | null) ?? [];
  const active = jobs.filter((j) => j.assignment_status !== "delivered");
  const done = jobs.filter((j) => j.assignment_status === "delivered");

  return (
    <main className="mx-auto max-w-2xl">
      <AutoRefresh seconds={8} />
      <h1 className="text-3xl font-semibold">My deliveries</h1>
      {error && <p role="alert" className="mt-4 rounded-lg border border-danger/40 bg-danger/10 px-4 py-3 text-sm text-danger">Could not load your deliveries. This page will retry.</p>}
      {active.length === 0 && !error && <p className="mt-4 text-muted-foreground" role="status">Nothing assigned to you right now. New jobs appear here automatically.</p>}
      <ul className="mt-4 flex flex-col gap-4">
        {active.map((j) => (
          <li key={j.assignment_id} data-order={j.order_number} className="rounded-lg border-2 border-border bg-surface p-4">
            <div className="flex items-start justify-between gap-2">
              <p className="font-mono text-sm font-semibold">{j.order_number}</p>
              <p className="text-sm font-medium" data-job-status={j.assignment_status}>{STATUS_TEXT[j.assignment_status]}</p>
            </div>
            <p className="mt-2 text-lg font-semibold">{j.zone}</p>
            <p>{j.address}{j.landmark ? ` (near ${j.landmark})` : ""}</p>
            {j.instructions && <p className="italic">“{j.instructions}”</p>}
            {j.assignment_status !== "delivered" && <DeliveryPin location={j.location} area={j.zone} rider orderNumber={j.order_number} />}
            <p className="mt-2">{j.customer} · <a className="underline" href={`tel:${j.phone}`}>{j.phone}</a></p>
            <ul className="mt-2 text-sm text-muted-foreground">{j.items.map((i) => <li key={i.name}>{i.quantity} × {i.name}</li>)}</ul>
            <p className="mt-2 text-sm">
              {j.payment_status === "verified" ? "Already paid." : j.payment_method === "cash" ? `Collect ${formatMWK(j.total)} in cash.` : `Payment by ${j.payment_method.replace("_", " ")} is confirmed by finance, not by you.`}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              Order is {j.order_status.replace(/_/g, " ")}{j.picked_up_at ? ` · collected ${timeFmt.format(new Date(j.picked_up_at))}` : ""}
            </p>
            <RiderJobActions assignmentId={j.assignment_id} orderNumber={j.order_number} status={j.assignment_status} orderReady={j.order_status === "ready" || j.order_status === "out_for_delivery"} />
          </li>
        ))}
      </ul>
      {done.length > 0 && (
        <section aria-labelledby="done-h" className="mt-8">
          <h2 id="done-h" className="text-xl font-semibold">Delivered in the last day ({done.length})</h2>
          <ul className="mt-2 text-sm">
            {done.map((j) => <li key={j.assignment_id} data-done={j.order_number}>{j.order_number} · {j.zone} · delivered {j.delivered_at ? timeFmt.format(new Date(j.delivered_at)) : ""}</li>)}
          </ul>
        </section>
      )}
    </main>
  );
}
