import { Suspense } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { AutoRefresh } from "@/components/common/auto-refresh";
import { Button } from "@/components/ui/button";
import { StatusBadge, type OrderStatus } from "@/components/ui/status-badge";
import { getCurrentCustomer } from "@/lib/auth/session";
import { PAYMENT_LABELS, type PaymentMethod } from "@/lib/orders/checkout";
import { createAdminClient } from "@/lib/supabase/admin";
import { formatMWK } from "@/lib/utils";

export const metadata: Metadata = { title: "Order confirmation", robots: { index: false, follow: false } };

type Custom = { group: string; option: string; price_delta: number };
type OrderDetail = {
  id: string; order_number: string; type: "dine_in" | "delivery"; status: OrderStatus; subtotal: string | number; delivery_fee: string | number;
  total: string | number; payment_method: PaymentMethod; payment_status: string; delivery_address: string | null;
  special_instructions: string | null; created_at: string; tables: { label: string } | null; delivery_zones: { name: string } | null;
  order_items: { id: string; item_name: string; unit_price: string | number; quantity: number; customisations: Custom[]; notes: string | null }[];
};

const dateFormat = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: "Africa/Blantyre" });

async function OrderContent({ params }: { params: Promise<{ orderNumber: string }> }) {
  const [{ orderNumber }, me] = await Promise.all([params, getCurrentCustomer()]);
  if (!me) redirect(`/login?next=${encodeURIComponent(`/order/${orderNumber}`)}`);
  if (!/^C92-\d{8}-\d{4,}$/.test(orderNumber)) notFound();

  // Scoped to the signed-in customer: other people's order numbers look like "not found".
  const { data } = await createAdminClient()
    .from("orders")
    .select("id, order_number, type, status, subtotal, delivery_fee, total, payment_method, payment_status, delivery_address, special_instructions, created_at, tables(label), delivery_zones(name), order_items(id, item_name, unit_price, quantity, customisations, notes)")
    .eq("order_number", orderNumber)
    .eq("customer_id", me.id)
    .maybeSingle();
  if (!data) notFound();
  const o = data as unknown as OrderDetail;

  // Rider details are shown once a rider has accepted the job (never before, and never for other customers' orders).
  let rider: { full_name: string; phone: string | null } | null = null;
  let deliveredAt: string | null = null;
  if (o.type === "delivery") {
    const { data: a } = await createAdminClient()
      .from("delivery_assignments")
      .select("status, delivered_at, employees(full_name, phone)")
      .eq("order_id", o.id)
      .in("status", ["accepted", "picked_up", "delivered"])
      .order("assigned_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    const emp = (a as unknown as { employees: { full_name: string; phone: string | null } | null } | null)?.employees;
    if (emp) rider = emp;
    deliveredAt = (a as { delivered_at: string | null } | null)?.delivered_at ?? null;
  }
  const DELIVERY_TEXT: Record<string, string> = {
    pending: "We have your order and will confirm it shortly.", received: "We are checking your order.",
    confirmed: "Your order is confirmed and going to the kitchen.", preparing: "Your food is being prepared.",
    ready: "Your order is ready and waiting for the rider.", out_for_delivery: "Your order is on its way.",
    delivered: "Your order has been delivered. Enjoy!", completed: "Delivered. Thank you for ordering from Cafe 92.",
  };

  const finished = o.status === "completed" || o.status === "cancelled" || o.status === "delivered";

  return (
    <div className="flex flex-col gap-6">
      {!finished && <AutoRefresh seconds={10} />}
      <div role="status" className="rounded-lg border border-success/40 bg-success/10 p-4">
        <p className="font-semibold text-success">Thank you! We have received your order.</p>
        <p className="mt-1 text-sm">
          Order number <span className="font-mono font-semibold">{o.order_number}</span> · {dateFormat.format(new Date(o.created_at))}
        </p>
      </div>

      <section className="rounded-lg border border-border bg-surface p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-xl font-semibold">{o.type === "delivery" ? "Delivery" : "Dine-in"}</h2>
          <StatusBadge status={o.status} />
        </div>
        {o.type === "delivery" ? (
          <>
            <p className="mt-2 text-sm text-muted-foreground">{o.delivery_zones?.name}: {o.delivery_address}</p>
            {DELIVERY_TEXT[o.status] && <p className="mt-2 font-medium" data-delivery-progress>{DELIVERY_TEXT[o.status]}</p>}
            {rider && o.status !== "cancelled" && (
              <p className="mt-1 text-sm" data-rider>
                Your rider: <strong>{rider.full_name}</strong>
                {rider.phone && <> · <a className="underline" href={`tel:${rider.phone}`}>{rider.phone}</a></>}
              </p>
            )}
            {deliveredAt && <p className="mt-1 text-sm text-muted-foreground">Delivered at {dateFormat.format(new Date(deliveredAt))}</p>}
          </>
        ) : (
          <p className="mt-2 text-sm text-muted-foreground">Table {o.tables?.label}</p>
        )}
        {o.special_instructions && <p className="mt-2 text-sm italic">“{o.special_instructions}”</p>}
      </section>

      <section className="rounded-lg border border-border bg-surface p-4">
        <h2 className="text-xl font-semibold">Items</h2>
        <ul className="mt-3 flex flex-col gap-2 text-sm">
          {o.order_items.map((i) => (
            <li key={i.id} className="flex justify-between gap-3">
              <span>
                {i.quantity} × {i.item_name}
                {i.customisations.length > 0 && <span className="text-muted-foreground"> ({i.customisations.map((c) => c.option).join(", ")})</span>}
                {i.notes && <span className="block italic text-muted-foreground">“{i.notes}”</span>}
              </span>
              <span className="whitespace-nowrap">{formatMWK(Number(i.unit_price) * i.quantity)}</span>
            </li>
          ))}
        </ul>
        <dl className="mt-4 flex flex-col gap-1 border-t border-border pt-3 text-sm">
          <div className="flex justify-between"><dt>Subtotal</dt><dd>{formatMWK(o.subtotal)}</dd></div>
          {o.type === "delivery" && <div className="flex justify-between"><dt>Delivery</dt><dd>{formatMWK(o.delivery_fee)}</dd></div>}
          <div className="flex justify-between pt-1 text-lg font-semibold"><dt>Total</dt><dd>{formatMWK(o.total)}</dd></div>
        </dl>
        <p className="mt-3 text-sm text-muted-foreground">
          Payment: {PAYMENT_LABELS[o.payment_method]} ·{" "}
          {o.payment_status === "verified" ? "paid" : "not yet paid"}. {o.payment_method !== "cash" && "We will confirm electronic payments once we have verified them."}
        </p>
      </section>

      <div className="flex flex-col gap-3 sm:flex-row">
        <Button asChild><Link href="/account">View all my orders</Link></Button>
        <Button asChild variant="outline"><Link href="/menu">Back to the menu</Link></Button>
      </div>
    </div>
  );
}

export default function OrderPage({ params }: PageProps<"/order/[orderNumber]">) {
  return (
    <main className="mx-auto w-full max-w-3xl px-4 py-10 sm:px-6">
      <h1 className="mb-6 text-4xl font-semibold">Order confirmation</h1>
      <Suspense fallback={<div aria-busy="true" className="h-64 animate-pulse rounded-lg bg-muted" />}>
        <OrderContent params={params} />
      </Suspense>
    </main>
  );
}
