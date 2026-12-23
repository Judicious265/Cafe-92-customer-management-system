import { Suspense } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { ArrowRight, Armchair, Hand, QrCode, Smartphone } from "lucide-react";
import { getTableContext } from "@/lib/table-context";

export const metadata: Metadata = {
  title: "Order at your table",
  description: "Scan the QR code on your table at Cafe 92, choose your food and drinks, and a waiter brings them to you.",
};

const STEPS = [
  { Icon: QrCode, title: "Find the QR code", text: "Each table at Cafe 92 has its own QR code. Look on the table or its stand." },
  { Icon: Smartphone, title: "Scan it with your phone", text: "Open your camera and point it at the code. Tap the link that appears. No app to install." },
  { Icon: Armchair, title: "Order and relax", text: "Choose your food and drinks. Your waiter brings them to your table, and you can pay at the table." },
];

/** Reads the table cookie, so it streams in behind the static page. */
async function TableStatus() {
  const table = await getTableContext();
  if (!table) {
    return (
      <div className="rounded-xl border border-border bg-muted/60 p-5">
        <h2 className="font-sans! text-lg font-semibold">We don’t know your table yet</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Table ordering starts when you scan the QR code on your table. This is how we make sure your order reaches the right table.
          No QR code? Ask any waiter and they will help you, or order for delivery instead.
        </p>
        <Link href="/delivery" className="mt-4 inline-flex h-11 items-center gap-2 rounded-lg border border-border bg-surface px-5 text-sm font-semibold hover:bg-muted">
          Order for delivery instead <ArrowRight aria-hidden className="h-4 w-4" />
        </Link>
      </div>
    );
  }
  return (
    <div role="status" className="rounded-xl border border-success/40 bg-success/10 p-5">
      <h2 className="font-sans! text-lg font-semibold">You are at table {table.label}</h2>
      <p className="mt-1 text-sm text-muted-foreground">Your table is set. Anything you order now is brought to you.</p>
      <div className="mt-4 flex flex-wrap items-center gap-4">
        <Link href="/menu" className="inline-flex h-12 items-center gap-2 rounded-lg bg-primary px-6 font-semibold text-primary-foreground hover:opacity-90">
          Start ordering <ArrowRight aria-hidden className="h-4 w-4" />
        </Link>
        <Link href="/t/leave" prefetch={false} className="text-sm underline underline-offset-4">Not at this table?</Link>
      </div>
    </div>
  );
}

export default function DineInPage() {
  return (
    <main className="mx-auto w-full max-w-3xl px-4 py-10 sm:px-6">
      <p className="text-sm font-medium uppercase tracking-wide text-accent">At the restaurant</p>
      <h1 className="mt-1 text-4xl font-semibold sm:text-5xl">Order at your table</h1>
      <p className="mt-3 text-lg text-muted-foreground">Scan, choose, and we bring it to you. No waiting to catch a waiter’s eye.</p>

      <div className="mt-8">
        <Suspense fallback={<div className="h-28 animate-pulse rounded-xl bg-muted" aria-hidden />}>
          <TableStatus />
        </Suspense>
      </div>

      <ol className="mt-8 grid gap-4 sm:grid-cols-3">
        {STEPS.map(({ Icon, title, text }, i) => (
          <li key={title} className="flex flex-col gap-2 rounded-xl border border-border bg-surface p-5 shadow-sm">
            <span className="flex h-11 w-11 items-center justify-center rounded-lg bg-primary text-primary-foreground"><Icon aria-hidden className="h-5 w-5" /></span>
            <h2 className="font-sans! text-base font-semibold"><span className="mr-1.5 text-accent">{i + 1}.</span>{title}</h2>
            <p className="text-sm text-muted-foreground">{text}</p>
          </li>
        ))}
      </ol>

      <p className="mt-8 flex items-start gap-2 text-sm text-muted-foreground">
        <Hand aria-hidden className="mt-0.5 h-4 w-4 shrink-0" />
        <span>You can <Link href="/menu" className="underline underline-offset-4">browse the menu</Link> at any time. To order for your table, scan its QR code first; an order placed without a table is a delivery order.</span>
      </p>
    </main>
  );
}
