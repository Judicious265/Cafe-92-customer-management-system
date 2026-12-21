"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Home, ShoppingBag, User, UtensilsCrossed } from "lucide-react";
import { cartCount } from "@/lib/cart/cart";
import { useCart } from "@/lib/cart/store";
import { cn } from "@/lib/utils";

const LINKS = [
  { href: "/", label: "Home" },
  { href: "/menu", label: "Menu" },
  { href: "/#visit", label: "Visit us" },
];

/** Desktop links, with the current page marked (text weight and underline, not colour alone). */
export function SiteNavLinks() {
  const path = usePathname();
  return (
    <>
      {LINKS.map((n) => {
        const active = n.href === path;
        return (
          <Link
            key={n.href}
            href={n.href}
            aria-current={active ? "page" : undefined}
            className={cn(
              "hidden rounded-lg px-3 py-2 text-sm font-medium hover:bg-muted sm:inline-flex",
              active && "underline decoration-2 underline-offset-8",
            )}
          >
            {n.label}
          </Link>
        );
      })}
    </>
  );
}

/** Phone-only bottom bar: the four places a diner uses most, within thumb reach. */
export function MobileTabs() {
  const path = usePathname();
  const count = cartCount(useCart());
  const tabs = [
    { href: "/", label: "Home", Icon: Home, match: (p: string) => p === "/" },
    { href: "/menu", label: "Menu", Icon: UtensilsCrossed, match: (p: string) => p.startsWith("/menu") },
    { href: "/cart", label: "Cart", Icon: ShoppingBag, match: (p: string) => p.startsWith("/cart") || p.startsWith("/checkout") },
    { href: "/account", label: "Account", Icon: User, match: (p: string) => p.startsWith("/account") || p.startsWith("/order") || p.startsWith("/login") },
  ];
  return (
    <nav aria-label="Quick links" className="fixed inset-x-0 bottom-0 z-30 border-t border-border bg-surface/95 pb-[env(safe-area-inset-bottom)] backdrop-blur sm:hidden">
      <ul className="mx-auto grid max-w-md grid-cols-4">
        {tabs.map(({ href, label, Icon, match }) => {
          const active = match(path);
          return (
            <li key={href}>
              <Link
                href={href}
                aria-current={active ? "page" : undefined}
                aria-label={label === "Cart" ? (count ? `Cart, ${count} items` : "Cart, empty") : label}
                className={cn("relative flex h-16 flex-col items-center justify-center gap-1 text-xs font-medium", active ? "text-primary" : "text-muted-foreground")}
              >
                <span className="relative">
                  <Icon aria-hidden className={cn("h-6 w-6", active && "stroke-[2.5]")} />
                  {label === "Cart" && count > 0 && (
                    <span aria-hidden className="absolute -right-2.5 -top-1.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-accent px-1 text-[10px] font-bold text-white">{count}</span>
                  )}
                </span>
                <span aria-hidden>{label}</span>
                {active && <span aria-hidden className="absolute top-0 h-0.5 w-10 rounded-full bg-primary" />}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
