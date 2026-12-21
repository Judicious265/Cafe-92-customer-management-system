import { Martini, UtensilsCrossed } from "lucide-react";
import { AddToCart } from "@/components/cart/add-to-cart";
import { MediaImage } from "@/components/ui/media-image";
import { cn, formatMWK } from "@/lib/utils";
import type { MenuItem } from "@/lib/data/types";

export function MenuItemCard({ item, alcoholic }: { item: MenuItem; alcoholic?: boolean }) {
  const groups = new Map<string, string[]>();
  for (const c of item.customisations) {
    const label = c.price_delta > 0 ? `${c.option_name} (+${formatMWK(c.price_delta)})` : c.option_name;
    groups.set(c.group_name, [...(groups.get(c.group_name) ?? []), label]);
  }

  return (
    <article
      className={cn(
        "flex flex-col overflow-hidden rounded-xl border border-border bg-surface shadow-sm transition-shadow hover:shadow-md",
        !item.is_available && "opacity-70",
      )}
    >
      <div className={cn("relative bg-muted", item.image_url ? "aspect-[4/3]" : "h-24 bg-gradient-to-br from-primary/15 via-accent/10 to-accent-3/20")}>
        {item.image_url ? (
          <MediaImage
            src={item.image_url}
            alt={item.name}
            fill
            sizes="(min-width: 1024px) 25vw, (min-width: 640px) 50vw, 100vw"
            className={cn("object-cover", !item.is_available && "grayscale")}
          />
        ) : (
          <div aria-hidden className="flex h-full items-center justify-center text-primary/40">
            {alcoholic ? <Martini className="h-10 w-10" /> : <UtensilsCrossed className="h-10 w-10" />}
          </div>
        )}
        <div className="absolute left-3 top-3 flex gap-2">
          {item.is_special && (
            <span className="rounded-full bg-accent-3 px-3 py-1 text-xs font-semibold text-black">Special</span>
          )}
          {alcoholic && (
            <span className="rounded-full bg-primary px-3 py-1 text-xs font-semibold text-primary-foreground">18+</span>
          )}
        </div>
      </div>
      <div className="flex flex-1 flex-col gap-2 p-4">
        <div className="flex items-start justify-between gap-3">
          <h3 className="font-sans text-lg font-semibold leading-snug">{item.name}</h3>
          <p className="whitespace-nowrap font-semibold text-primary">{formatMWK(item.price)}</p>
        </div>
        {item.description && <p className="text-sm text-muted-foreground">{item.description}</p>}
        {groups.size > 0 && (
          <dl className="mt-1 space-y-1 text-xs text-muted-foreground">
            {[...groups.entries()].map(([group, options]) => (
              <div key={group}>
                <dt className="inline font-medium text-foreground">{group}: </dt>
                <dd className="inline">{options.join(", ")}</dd>
              </div>
            ))}
          </dl>
        )}
        {item.is_available ? (
          <div className="mt-auto flex flex-col pt-3">
            <AddToCart item={item} />
          </div>
        ) : (
          <p className="mt-auto pt-2 text-sm font-medium text-danger">Currently unavailable</p>
        )}
      </div>
    </article>
  );
}
