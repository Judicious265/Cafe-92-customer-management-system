"use client";

import Link from "next/link";
import { Minus, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { MAX_QTY, reconcile } from "@/lib/cart/cart";
import { cartActions, useCart } from "@/lib/cart/store";
import type { MenuItem } from "@/lib/data/types";
import { formatMWK } from "@/lib/utils";

export function CartView({ items }: { items: MenuItem[] }) {
  const lines = useCart();
  const { priced, problems, subtotal } = reconcile(lines, items);

  if (lines.length === 0) {
    return (
      <div className="rounded-lg border border-dashed border-border p-10 text-center">
        <p className="text-muted-foreground">Your cart is empty.</p>
        <Button asChild className="mt-4"><Link href="/menu">Browse the menu</Link></Button>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      {problems.length > 0 && (
        <section role="alert" className="rounded-lg border border-danger/40 bg-danger/10 p-4">
          <h2 className="font-semibold text-danger">Some items can’t be ordered right now</h2>
          <ul className="mt-2 flex flex-col gap-2">
            {problems.map((p) => (
              <li key={p.line.key} className="flex items-center justify-between gap-3 text-sm">
                <span>{p.name ? <strong>{p.name}</strong> : "An item"}: {p.reason}</span>
                <Button size="sm" variant="outline" onClick={() => cartActions.remove(p.line.key)}>Remove</Button>
              </li>
            ))}
          </ul>
        </section>
      )}

      <ul className="flex flex-col gap-3">
        {priced.map(({ line, item, options, unit, total }) => (
          <li key={line.key} className="rounded-lg border border-border bg-surface p-4">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="font-semibold">{item.name}</p>
                {options.length > 0 && (
                  <p className="text-sm text-muted-foreground">
                    {options.map((o) => o.name).join(", ")}
                  </p>
                )}
                {line.notes && <p className="text-sm italic text-muted-foreground">“{line.notes}”</p>}
                <p className="mt-1 text-sm text-muted-foreground">{formatMWK(unit)} each</p>
              </div>
              <p className="whitespace-nowrap font-semibold">{formatMWK(total)}</p>
            </div>
            <div className="mt-3 flex items-center gap-2">
              <Button size="sm" variant="outline" aria-label={`Decrease ${item.name}`} onClick={() => cartActions.setQuantity(line.key, line.quantity - 1)}>
                <Minus className="h-4 w-4" />
              </Button>
              <span className="w-8 text-center font-medium" aria-label={`${line.quantity} in cart`}>{line.quantity}</span>
              <Button size="sm" variant="outline" aria-label={`Increase ${item.name}`} disabled={line.quantity >= MAX_QTY} onClick={() => cartActions.setQuantity(line.key, line.quantity + 1)}>
                <Plus className="h-4 w-4" />
              </Button>
              <Button size="sm" variant="ghost" className="ml-auto" aria-label={`Remove ${item.name}`} onClick={() => cartActions.remove(line.key)}>
                <Trash2 className="h-4 w-4" /> Remove
              </Button>
            </div>
          </li>
        ))}
      </ul>

      <div className="rounded-lg border border-border bg-surface p-4">
        <div className="flex justify-between text-lg font-semibold">
          <span>Subtotal</span><span>{formatMWK(subtotal)}</span>
        </div>
        <p className="mt-1 text-sm text-muted-foreground">Delivery fees, if any, are added at checkout.</p>
        <div className="mt-4 flex flex-col gap-3 sm:flex-row">
          <Button asChild variant="outline" className="sm:flex-1"><Link href="/menu">Add more items</Link></Button>
          {priced.length > 0 && problems.length === 0 ? (
            <Button asChild className="sm:flex-1"><Link href="/checkout">Checkout</Link></Button>
          ) : (
            <Button disabled className="sm:flex-1">Fix the items above to continue</Button>
          )}
        </div>
      </div>
    </div>
  );
}
