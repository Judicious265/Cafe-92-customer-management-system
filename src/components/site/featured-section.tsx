import { MenuItemCard } from "@/components/site/menu-item-card";
import { getMenu } from "@/lib/data/public";

/** Streams in separately because menu availability is intentionally near-real-time. */
export async function FeaturedSection() {
  const { categories, items } = await getMenu();
  const alcoholic = new Set(categories.filter((c) => c.is_alcoholic).map((c) => c.id));
  const featured = items.filter((i) => i.is_special && i.is_available).slice(0, 6);
  if (featured.length === 0) return null;

  return (
    <section aria-labelledby="featured" className="mx-auto max-w-6xl px-4 py-6 sm:px-6">
      <h2 id="featured" className="mb-6 text-3xl font-semibold">
        Featured today
      </h2>
      <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
        {featured.map((item) => (
          <MenuItemCard key={item.id} item={item} alcoholic={alcoholic.has(item.category_id)} />
        ))}
      </div>
    </section>
  );
}

export function FeaturedFallback() {
  return (
    <div aria-hidden className="mx-auto max-w-6xl px-4 py-6 sm:px-6">
      <div className="mb-6 h-9 w-48 animate-pulse rounded bg-muted" />
      <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
        {[0, 1, 2].map((n) => (
          <div key={n} className="h-72 animate-pulse rounded-lg bg-muted" />
        ))}
      </div>
    </div>
  );
}
