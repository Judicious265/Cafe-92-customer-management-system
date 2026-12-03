"use client";

import { useRef, useState } from "react";
import { Minus, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { MAX_NOTE, MAX_QTY } from "@/lib/cart/cart";
import { cartActions } from "@/lib/cart/store";
import type { MenuItem } from "@/lib/data/types";
import { cn, formatMWK } from "@/lib/utils";

/** Add-to-cart button. Items with options open a small dialog; plain items are added in one tap. */
export function AddToCart({ item }: { item: MenuItem }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [qty, setQty] = useState(1);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [notes, setNotes] = useState("");
  const [added, setAdded] = useState(false);

  const groups = new Map<string, MenuItem["customisations"]>();
  for (const c of item.customisations) groups.set(c.group_name, [...(groups.get(c.group_name) ?? []), c]);
  const hasOptions = groups.size > 0;

  if (!item.is_available) return null;

  const unit = item.price + item.customisations.filter((c) => picked.has(c.id)).reduce((n, c) => n + c.price_delta, 0);

  function flash() {
    setAdded(true);
    setTimeout(() => setAdded(false), 1800);
  }
  function quickAdd() {
    cartActions.add({ itemId: item.id, quantity: 1 });
    flash();
  }
  function toggle(c: MenuItem["customisations"][number]) {
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(c.id)) {
        next.delete(c.id);
      } else {
        if (!c.allow_multiple) {
          for (const other of item.customisations) if (other.group_name === c.group_name) next.delete(other.id);
        }
        next.add(c.id);
      }
      return next;
    });
  }
  function confirm() {
    cartActions.add({ itemId: item.id, quantity: qty, optionIds: [...picked], notes });
    dialog.current?.close();
    flash();
  }
  function open() {
    setQty(1); setPicked(new Set()); setNotes("");
    dialog.current?.showModal();
  }

  return (
    <>
      <Button
        type="button"
        size="md"
        className="mt-auto w-full"
        onClick={hasOptions ? open : quickAdd}
        aria-label={`${hasOptions ? "Choose options and add" : "Add"} ${item.name} to cart`}
      >
        {added ? "Added ✓" : hasOptions ? "Choose & add" : "Add to cart"}
      </Button>
      <span role="status" className="sr-only">{added ? `${item.name} added to cart` : ""}</span>

      <dialog
        ref={dialog}
        aria-labelledby={`dlg-${item.id}`}
        className="m-auto w-[min(32rem,calc(100vw-2rem))] rounded-lg border border-border bg-surface p-0 text-foreground backdrop:bg-black/50"
      >
        <div className="flex max-h-[85vh] flex-col">
          <div className="overflow-y-auto p-6">
            <h2 id={`dlg-${item.id}`} className="text-2xl font-semibold">{item.name}</h2>
            <p className="mt-1 text-primary">{formatMWK(item.price)}</p>

            {[...groups.entries()].map(([group, options]) => {
              const multi = options.some((o) => o.allow_multiple);
              return (
                <fieldset key={group} className="mt-5">
                  <legend className="font-medium">
                    {group} <span className="text-sm font-normal text-muted-foreground">{multi ? "(choose any)" : "(choose one)"}</span>
                  </legend>
                  <div className="mt-2 flex flex-col gap-2">
                    {options.map((o) => (
                      <label key={o.id} className={cn("flex min-h-11 cursor-pointer items-center justify-between gap-3 rounded-lg border px-3 py-2",
                        picked.has(o.id) ? "border-primary bg-muted" : "border-border")}>
                        <span className="flex items-center gap-3">
                          <input
                            type={o.allow_multiple ? "checkbox" : "radio"}
                            name={`g-${item.id}-${group}`}
                            checked={picked.has(o.id)}
                            onChange={() => toggle(o)}
                            onClick={() => { if (!o.allow_multiple && picked.has(o.id)) toggle(o); }}
                            className="h-4 w-4 accent-[var(--brand-primary)]"
                          />
                          {o.option_name}
                        </span>
                        {o.price_delta > 0 && <span className="text-sm text-muted-foreground">+{formatMWK(o.price_delta)}</span>}
                      </label>
                    ))}
                  </div>
                </fieldset>
              );
            })}

            <label className="mt-5 block text-sm font-medium" htmlFor={`note-${item.id}`}>Note for the kitchen (optional)</label>
            <textarea
              id={`note-${item.id}`}
              value={notes}
              maxLength={MAX_NOTE}
              onChange={(e) => setNotes(e.target.value)}
              rows={2}
              className="mt-1 w-full rounded-lg border border-border bg-surface p-3 text-base focus-visible:outline-2 focus-visible:outline-ring"
            />

            <div className="mt-5 flex items-center gap-3">
              <span className="font-medium">Quantity</span>
              <Button type="button" variant="outline" size="sm" aria-label="Decrease quantity" onClick={() => setQty((q) => Math.max(1, q - 1))}><Minus className="h-4 w-4" /></Button>
              <span aria-live="polite" className="w-8 text-center font-semibold">{qty}</span>
              <Button type="button" variant="outline" size="sm" aria-label="Increase quantity" onClick={() => setQty((q) => Math.min(MAX_QTY, q + 1))}><Plus className="h-4 w-4" /></Button>
            </div>
          </div>
          <div className="flex gap-3 border-t border-border p-4">
            <Button type="button" variant="outline" className="flex-1" onClick={() => dialog.current?.close()}>Cancel</Button>
            <Button type="button" className="flex-1" onClick={confirm}>Add · {formatMWK(unit * qty)}</Button>
          </div>
        </div>
      </dialog>
    </>
  );
}
