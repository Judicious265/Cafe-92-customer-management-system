import { SOURCE_LABEL, type LocationSource } from "@/lib/orders/location";
import { Suspense } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { AutoRefresh } from "@/components/common/auto-refresh";
import { Button } from "@/components/ui/button";
import { FeedbackForm } from "@/components/order/feedback-form";
import { OrderProgress } from "@/components/order/order-progress";
import { PaymentReferenceForm } from "@/components/order/payment-reference-form";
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
  // The customer's own confirmed pin (the database only returns it for the customer's own order).
  type Pin = { latitude: number | null; longitude: number | null; source: LocationSource; confirmed: boolean };
  let pin = null as Pin | null;
  if (o.type === "delivery") {
    const { data: l } = await createAdminClient().rpc("customer_order_location", { p_customer: me.id, p_order: o.id });
    pin = (l as Pin | null) ?? null;
  }
  const canRate = ["served", "delivered", "completed"].includes(o.status);
  const { data: fbRow } = canRate ? await createAdminClient().from("customer_feedback").select("rating").eq("order_id", o.id).maybeSingle() : { data: null };
  const existingFeedback = fbRow as { rating: number } | null;
  // Payment: what the customer still has to do, and how to pay (instructions are set by the restaurant).
  const admin = createAdminClient();
  const [{ data: pay }, { data: setting }] = await Promise.all([
    admin.from("payments").select("status, reference").eq("order_id", o.id).order("created_at", { ascending: false }).limit(1).maybeSingle(),
    admin.from("restaurant_settings").select("value").eq("key", "payment_instructions").maybeSingle(),
  ]);
  const payStatus = (pay as { status: string; reference: string | null } | null)?.status ?? o.payment_status;
  const payRef = (pay as { reference: string | null } | null)?.reference ?? null;
  const instructions = (setting as { value: Record<string, string> | null } | null)?.value?.[o.payment_method] ?? null;
  const needsPayment = o.payment_method !== "cash" && o.status !== "cancelled" && ["pending", "awaiting_verification", "failed"].includes(payStatus);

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
      <div role="status" className="rounded-xl border border-success/40 bg-success/10 p-4 sm:p-5">
        <p className="font-semibold text-success">Thank you! We have received your order.</p>
        <p className="mt-1 text-sm">
          Order number <span className="font-mono font-semibold">{o.order_number}</span> · {dateFormat.format(new Date(o.created_at))}
        </p>
      </div>

      <section className="rounded-xl border border-border bg-surface p-4 shadow-sm sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-xl font-semibold">{o.type === "delivery" ? "Delivery" : "Dine-in"}</h2>
          <StatusBadge status={o.status} />
        </div>
        <OrderProgress type={o.type} status={o.status} />
        {o.type === "delivery" ? (
          <>
            <p className="mt-2 text-sm text-muted-foreground">{o.delivery_zones?.name}: {o.delivery_address}</p>
            {pin?.confirmed && (
              <p className="text-sm text-muted-foreground" data-your-pin>
                {pin.latitude !== null && pin.longitude !== null ? `Delivery pin confirmed (${SOURCE_LABEL[pin.source]}): ${pin.latitude.toFixed(5)}, ${pin.longitude.toFixed(5)}` : "Delivery by written directions."}
              </p>
            )}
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

      <section className="rounded-xl border border-border bg-surface p-4 shadow-sm sm:p-5">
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
          {payStatus === "verified" ? "paid" : payStatus === "refunded" ? "refunded" : payStatus === "awaiting_verification" ? "waiting for us to check your payment" : "not yet paid"}.
        </p>
        {needsPayment && (
          <div className="mt-4 rounded-lg border border-border bg-background p-4" data-payment-box>
            <h3 className="font-semibold">How to pay with {PAYMENT_LABELS[o.payment_method]}</h3>
            <p className="mt-1 text-sm">{instructions ?? "Ask our staff for the payment number. Then send the payment and enter your reference below."}</p>
            <p className="mt-1 text-sm">Amount: <strong>{formatMWK(o.total)}</strong>. Quote <span className="font-mono">{o.order_number}</span> if you can.</p>
            {payStatus === "failed" && <p role="alert" className="mt-2 text-sm text-danger">We could not find that payment. Please check the reference and send it again.</p>}
            {payStatus === "awaiting_verification" && <p className="mt-2 text-sm text-muted-foreground" data-awaiting>We have your reference <span className="font-mono">{payRef}</span> and are checking it.</p>}
            <PaymentReferenceForm orderId={o.id} current={payStatus === "awaiting_verification" ? payRef : null} />
          </div>
        )}
      </section>

      {canRate && (
        <section aria-labelledby="fb-h" className="rounded-lg border border-border bg-surface p-4 sm:p-6" data-feedback>
          <h2 id="fb-h" className="mb-3 text-xl font-semibold">Your feedback</h2>
          {existingFeedback ? <p className="text-sm">You rated this order {existingFeedback.rating} out of 5. Thank you.</p> : <FeedbackForm orderId={o.id} />}
        </section>
      )}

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
