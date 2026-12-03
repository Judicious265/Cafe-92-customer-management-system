import { Suspense } from "react";
import type { Metadata } from "next";
import { CartView } from "@/components/cart/cart-view";
import { getMenu } from "@/lib/data/public";

export const metadata: Metadata = { title: "Your cart", robots: { index: false, follow: false } };

async function CartContent() {
  const { items } = await getMenu(); // fresh: prices and availability must be current
  return <CartView items={items} />;
}

export default function CartPage() {
  return (
    <main className="mx-auto w-full max-w-3xl px-4 py-10 sm:px-6">
      <h1 className="mb-6 text-4xl font-semibold">Your cart</h1>
      <Suspense fallback={<div aria-busy="true" className="h-40 animate-pulse rounded-lg bg-muted" />}>
        <CartContent />
      </Suspense>
    </main>
  );
}
