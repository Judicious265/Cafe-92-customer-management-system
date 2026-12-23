import { Suspense } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { ArrowRight, Banknote, MapPin, Truck } from "lucide-react";
import { getDeliveryZones } from "@/lib/data/orders";
import { getTableContext } from "@/lib/table-context";
import { formatMWK } from "@/lib/utils";

export const metadata: Metadata = {
  title: "Delivery in Lilongwe",
  description: "Order Cafe 92 food and drinks for delivery across Lilongwe. See the areas we deliver to and the delivery fee for each.",
};

async function Areas() {
  const zones = await getDeliveryZones();
  if (zones.length === 0) {
    return <p className="rounded-xl border border-border bg-muted/60 p-5 text-sm text-muted-foreground">Delivery areas will be listed here soon. Please check back, or call us to ask.</p>;
  }
  return (
    <ul className="grid gap-2 sm:grid-cols-2" aria-label="Delivery areas and fees">
      {zones.map((z) => (
        <li key={z.id} className="flex items-center justify-between gap-3 rounded-lg border border-border bg-surface px-4 py-3">
          <span className="flex items-center gap-2 font-medium"><MapPin aria-hidden className="h-4 w-4 shrink-0 text-primary" />{z.name}</span>
          <span className="shrink-0 text-sm text-muted-foreground">{formatMWK(z.fee)}</span>
        </li>
      ))}
    </ul>
  );
}

/** Someone who scanned a table code is in "dine-in mode"; delivery needs them to leave it first. */
async function StartButton() {
  const table = await getTableContext();
  if (table) {
    return (
      <div className="rounded-xl border border-border bg-muted/60 p-5">
        <p className="text-sm">You are currently ordering for <strong>table {table.label}</strong>. To order for delivery instead, leave the table first.</p>
        <Link href="/t/leave" prefetch={false} className="mt-3 inline-flex h-12 items-center gap-2 rounded-lg bg-primary px-6 font-semibold text-primary-foreground hover:opacity-90">
          Order for delivery instead <ArrowRight aria-hidden className="h-4 w-4" />
        </Link>
      </div>
    );
  }
  return (
    <Link href="/menu" className="inline-flex h-13 items-center gap-2 rounded-xl bg-primary px-8 text-lg font-semibold text-primary-foreground shadow-md hover:opacity-90">
      Start a delivery order <ArrowRight aria-hidden className="h-5 w-5" />
    </Link>
  );
}

export default function DeliveryPage() {
  return (
    <main className="mx-auto w-full max-w-3xl px-4 py-10 sm:px-6">
      <p className="text-sm font-medium uppercase tracking-wide text-accent">Delivered in Lilongwe</p>
      <h1 className="mt-1 text-4xl font-semibold sm:text-5xl">Cafe 92, at your door</h1>
      <p className="mt-3 text-lg text-muted-foreground">Choose from the menu, tell us your area and address, and we bring your order to you.</p>

      <div className="mt-8"><Suspense fallback={<div className="h-12 w-64 animate-pulse rounded-xl bg-muted" aria-hidden />}><StartButton /></Suspense></div>

      <section aria-labelledby="areas-h" className="mt-10">
        <h2 id="areas-h" className="mb-3 text-2xl font-semibold">Where we deliver</h2>
        <Suspense fallback={<div className="h-32 animate-pulse rounded-xl bg-muted" aria-hidden />}><Areas /></Suspense>
      </section>

      <section aria-labelledby="how-d" className="mt-10 grid gap-4 sm:grid-cols-2">
        <h2 id="how-d" className="sr-only">How delivery works</h2>
        <div className="flex gap-3 rounded-xl border border-border bg-surface p-5 shadow-sm">
          <Truck aria-hidden className="mt-0.5 h-6 w-6 shrink-0 text-primary" />
          <div><h3 className="font-sans! font-semibold">Follow it live</h3><p className="mt-1 text-sm text-muted-foreground">Sign in with your nickname and phone number to see your order move from the kitchen to your door.</p></div>
        </div>
        <div className="flex gap-3 rounded-xl border border-border bg-surface p-5 shadow-sm">
          <Banknote aria-hidden className="mt-0.5 h-6 w-6 shrink-0 text-primary" />
          <div><h3 className="font-sans! font-semibold">Pay your way</h3><p className="mt-1 text-sm text-muted-foreground">Cash on delivery, Airtel Money, TNM Mpamba or bank transfer. For electronic payments you send us the payment reference and our team checks it.</p></div>
        </div>
      </section>
    </main>
  );
}
