"use client";

import Link from "next/link";
import { ShoppingBag } from "lucide-react";
import { cartCount } from "@/lib/cart/cart";
import { useCart } from "@/lib/cart/store";

export function CartLink({ className = "" }: { className?: string }) {
  const count = cartCount(useCart());
  return (
    <Link href="/cart" className={`relative rounded-lg px-3 py-2 hover:bg-muted ${className}`} aria-label={count ? `Cart, ${count} items` : "Cart, empty"}>
      <ShoppingBag aria-hidden className="h-5 w-5" />
      {count > 0 && (
        <span aria-hidden className="absolute -right-0.5 -top-0.5 flex h-5 min-w-5 items-center justify-center rounded-full bg-accent px-1 text-xs font-semibold text-white">
          {count}
        </span>
      )}
    </Link>
  );
}
