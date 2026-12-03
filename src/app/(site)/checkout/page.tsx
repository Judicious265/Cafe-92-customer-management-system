import { Suspense } from "react";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { CheckoutForm } from "@/components/checkout/checkout-form";
import { getCurrentCustomer } from "@/lib/auth/session";
import { getMenu, getSiteSettings } from "@/lib/data/public";
import { getDeliveryZones, getTableByToken } from "@/lib/data/orders";

export const metadata: Metadata = { title: "Checkout", robots: { index: false, follow: false } };

async function CheckoutContent({ searchParams }: { searchParams: Promise<{ table?: string }> }) {
  const [me, sp] = await Promise.all([getCurrentCustomer(), searchParams]);
  const tokenParam = typeof sp.table === "string" ? sp.table : "";
  if (!me) redirect(`/login?next=${encodeURIComponent("/checkout")}`);

  const table = tokenParam ? await getTableByToken(tokenParam) : null;
  const [{ categories, items }, settings, zones] = await Promise.all([getMenu(), getSiteSettings(), table ? [] : getDeliveryZones()]);

  return (
    <CheckoutForm
      items={items}
      alcoholicCategoryIds={categories.filter((c) => c.is_alcoholic).map((c) => c.id)}
      zones={zones}
      defaultPhone={me.phone}
      tableToken={table ? tokenParam : null}
      tableLabel={table?.label ?? null}
      alcoholNotice={settings.alcoholNotice}
    />
  );
}

export default function CheckoutPage({ searchParams }: PageProps<"/checkout">) {
  return (
    <main className="mx-auto w-full max-w-5xl px-4 py-10 sm:px-6">
      <h1 className="mb-6 text-4xl font-semibold">Checkout</h1>
      <Suspense fallback={<div aria-busy="true" className="h-64 animate-pulse rounded-lg bg-muted" />}>
        <CheckoutContent searchParams={searchParams as Promise<{ table?: string }>} />
      </Suspense>
    </main>
  );
}
