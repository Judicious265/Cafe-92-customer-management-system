"use client";

import { useMemo, useState } from "react";
import { Search } from "lucide-react";
import { MenuItemCard } from "@/components/site/menu-item-card";
import { cn } from "@/lib/utils";
import type { MenuCategory, MenuItem } from "@/lib/data/types";

export function MenuBrowser({
  categories,
  items,
  alcoholNotice,
}: {
  categories: MenuCategory[];
  items: MenuItem[];
  alcoholNotice: string;
}) {
  const [query, setQuery] = useState("");
  const [categoryId, setCategoryId] = useState<string>("all");
  const [onlyAvailable, setOnlyAvailable] = useState(false);

  const catById = useMemo(() => new Map(categories.map((c) => [c.id, c])), [categories]);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return items.filter((i) => {
      if (categoryId !== "all" && i.category_id !== categoryId) return false;
      if (onlyAvailable && !i.is_available) return false;
      if (!q) return true;
      return i.name.toLowerCase().includes(q) || (i.description ?? "").toLowerCase().includes(q);
    });
  }, [items, query, categoryId, onlyAvailable]);

  const grouped = useMemo(
    () =>
      categories
        .map((c) => ({ category: c, items: visible.filter((i) => i.category_id === c.id) }))
        .filter((g) => g.items.length > 0),
    [categories, visible],
  );

  const showsAlcohol = grouped.some((g) => g.category.is_alcoholic);

  if (items.length === 0) {
    return (
      <p className="rounded-lg border border-dashed border-border p-10 text-center text-muted-foreground">
        The menu is being updated. Please check back soon.
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="sticky top-[61px] z-20 -mx-4 flex flex-col gap-3 border-b border-border bg-background/95 px-4 py-3 backdrop-blur sm:top-[65px] sm:-mx-6 sm:px-6">
        <div className="relative">
          <Search aria-hidden className="pointer-events-none absolute left-3 top-1/2 h-5 w-5 -translate-y-1/2 text-muted-foreground" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search the menu"
            aria-label="Search the menu"
            className="h-12 w-full rounded-lg border border-border bg-surface pl-11 pr-3 text-base focus-visible:outline-2 focus-visible:outline-ring"
          />
        </div>
        <div className="-mx-4 flex items-center gap-2 overflow-x-auto px-4 pb-1 sm:mx-0 sm:flex-wrap sm:overflow-visible sm:px-0" role="group" aria-label="Filter by category">
          {[{ id: "all", name: "All" }, ...categories].map((c) => (
            <button
              key={c.id}
              type="button"
              aria-pressed={categoryId === c.id}
              onClick={() => setCategoryId(c.id)}
              className={cn(
                "h-10 shrink-0 rounded-full border px-4 text-sm font-medium transition-colors",
                categoryId === c.id
                  ? "border-primary bg-primary text-primary-foreground"
                  : "border-border bg-surface hover:bg-muted",
              )}
            >
              {c.name}
            </button>
          ))}
        </div>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={onlyAvailable}
            onChange={(e) => setOnlyAvailable(e.target.checked)}
            className="h-4 w-4 accent-[var(--brand-primary)]"
          />
          Show available items only
        </label>
      </div>

      {showsAlcohol && (
        <p role="note" className="rounded-lg border border-border bg-muted px-4 py-3 text-sm">
          {alcoholNotice}
        </p>
      )}

      {grouped.length === 0 ? (
        <p className="rounded-lg border border-dashed border-border p-10 text-center text-muted-foreground">
          Nothing matches your search. Try a different word or category.
        </p>
      ) : (
        grouped.map(({ category, items: list }) => (
          <section key={category.id} aria-labelledby={`cat-${category.id}`} className="flex flex-col gap-4">
            <h2 id={`cat-${category.id}`} className="flex items-baseline gap-3 text-2xl font-semibold">
              {category.name}
              <span className="font-sans text-sm font-normal text-muted-foreground">{list.length} item{list.length === 1 ? "" : "s"}</span>
            </h2>
            <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
              {list.map((item) => (
                <MenuItemCard key={item.id} item={item} alcoholic={catById.get(item.category_id)?.is_alcoholic} />
              ))}
            </div>
          </section>
        ))
      )}
    </div>
  );
}
