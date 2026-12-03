import { Suspense } from "react";
import type { Metadata } from "next";
import { MenuBrowser } from "@/components/site/menu-browser";
import { getMenu, getSiteSettings } from "@/lib/data/public";

export const metadata: Metadata = {
  title: "Menu",
  description: "Browse food and drinks at Cafe 92.",
};

/** Availability changes must reach customers quickly, so the menu streams in fresh. */
async function MenuContent() {
  const [{ categories, items }, settings] = await Promise.all([getMenu(), getSiteSettings()]);
  return <MenuBrowser categories={categories} items={items} alcoholNotice={settings.alcoholNotice} />;
}

function MenuSkeleton() {
  return (
    <div aria-busy="true" aria-label="Loading menu" className="flex flex-col gap-4">
      <div className="h-12 animate-pulse rounded-lg bg-muted" />
      <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
        {[0, 1, 2, 3, 4, 5].map((n) => (
          <div key={n} className="h-72 animate-pulse rounded-lg bg-muted" />
        ))}
      </div>
    </div>
  );
}

export default function MenuPage() {
  return (
    <main className="mx-auto w-full max-w-6xl px-4 py-10 sm:px-6">
      <h1 className="mb-6 text-4xl font-semibold">Menu</h1>
      <Suspense fallback={<MenuSkeleton />}>
        <MenuContent />
      </Suspense>
    </main>
  );
}
