"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useActionState, useEffect, useRef, useState } from "react";
import { SubmitButton } from "@/components/auth/form-parts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { hasAlcohol, reconcile } from "@/lib/cart/cart";
import { cartActions, useCart } from "@/lib/cart/store";
import type { MenuItem } from "@/lib/data/types";
import type { DeliveryZone } from "@/lib/data/orders";
import { placeOrderAction, type CheckoutState } from "@/lib/orders/actions";
import { PAYMENT_LABELS, PAYMENT_METHODS, type PaymentMethod } from "@/lib/orders/checkout";
import { cn, formatMWK } from "@/lib/utils";

const PAYMENT_HELP: Record<PaymentMethod, string> = {
  cash: "Pay the waiter or the rider when you receive your order.",
  airtel_money: "Staff will tell you how to pay. Your order is confirmed as paid only after we verify the payment.",
  tnm_mpamba: "Staff will tell you how to pay. Your order is confirmed as paid only after we verify the payment.",
  bank_transfer: "Staff will share the bank details. Your order is confirmed as paid only after we verify the transfer.",
};

type Props = {
  items: MenuItem[];
  alcoholicCategoryIds: string[];
  zones: DeliveryZone[];
  defaultPhone: string;
  tableToken: string | null;
  tableLabel: string | null;
  alcoholNotice: string;
};

export function CheckoutForm({ items, alcoholicCategoryIds, zones, defaultPhone, tableToken, tableLabel, alcoholNotice }: Props) {
  const router = useRouter();
  const lines = useCart();
  const { priced, problems, subtotal } = reconcile(lines, items);
  const dineIn = Boolean(tableToken);
  const alcohol = hasAlcohol(priced, new Set(alcoholicCategoryIds));

  const [state, formAction] = useActionState<CheckoutState, FormData>(placeOrderAction, {});
  const keyRef = useRef<string | null>(null); // one key per checkout attempt: retries cannot create a second order
  const handled = useRef(false);

  const [zoneId, setZoneId] = useState("");
  const [address, setAddress] = useState("");
  const [landmark, setLandmark] = useState("");
  const [instructions, setInstructions] = useState("");
  const [phone, setPhone] = useState(defaultPhone);
  const [method, setMethod] = useState<PaymentMethod>("cash");
  const [special, setSpecial] = useState("");
  const [age, setAge] = useState(false);

  useEffect(() => {
    if (state.orderNumber && !handled.current) {
      handled.current = true;
      cartActions.clear();
      router.push(`/order/${encodeURIComponent(state.orderNumber)}`);
    }
  }, [state.orderNumber, router]);

  const fee = dineIn ? 0 : (zones.find((z) => z.id === zoneId)?.fee ?? 0);
  const total = subtotal + fee;
  const fe = state.fieldErrors ?? {};
  const blocked = priced.length === 0 || problems.length > 0;

  if (lines.length === 0 && !state.orderNumber) {
    return (
      <div className="rounded-lg border border-dashed border-border p-10 text-center">
        <p className="text-muted-foreground">Your cart is empty.</p>
        <Button asChild className="mt-4"><Link href="/menu">Browse the menu</Link></Button>
      </div>
    );
  }

  return (
    <form
      action={(fd) => {
        keyRef.current ??= crypto.randomUUID();
        fd.set("idempotencyKey", keyRef.current);
        fd.set("cart", JSON.stringify(lines));
        formAction(fd);
      }}
      className="grid gap-8 lg:grid-cols-[1fr_22rem]"
      noValidate
    >
      <input type="hidden" name="type" value={dineIn ? "dine_in" : "delivery"} />
      {dineIn && <input type="hidden" name="tableToken" value={tableToken ?? ""} />}

      <div className="flex flex-col gap-8">
        {state.error && (
          <p role="alert" className="rounded-lg border border-danger/40 bg-danger/10 px-4 py-3 text-sm text-danger">{state.error}</p>
        )}

        {dineIn ? (
          <section className="rounded-lg border border-border bg-surface p-4">
            <h2 className="text-xl font-semibold">Dine-in</h2>
            <p className="mt-1">Your order will be brought to <strong>{tableLabel ?? "your table"}</strong>.</p>
            {fe.tableToken && <p role="alert" className="mt-2 text-sm text-danger">{fe.tableToken}</p>}
          </section>
        ) : (
          <section aria-labelledby="delivery" className="flex flex-col gap-4">
            <h2 id="delivery" className="text-xl font-semibold">Delivery details</h2>
            {zones.length === 0 ? (
              <p role="alert" className="rounded-lg border border-danger/40 bg-danger/10 px-4 py-3 text-sm text-danger">
                Delivery is not available right now. Please visit us or try again later.
              </p>
            ) : (
              <div className="flex flex-col gap-1.5">
                <label htmlFor="zoneId" className="text-sm font-medium">Delivery area (Lilongwe)</label>
                <select id="zoneId" name="zoneId" value={zoneId} onChange={(e) => setZoneId(e.target.value)}
                  aria-invalid={fe.zoneId ? true : undefined}
                  className={cn("h-11 rounded-lg border bg-surface px-3 text-base focus-visible:outline-2 focus-visible:outline-ring", fe.zoneId ? "border-danger" : "border-border")}>
                  <option value="">Choose your area…</option>
                  {zones.map((z) => <option key={z.id} value={z.id}>{z.name} · delivery {formatMWK(z.fee)}</option>)}
                </select>
                {fe.zoneId && <p role="alert" className="text-sm text-danger">{fe.zoneId}</p>}
              </div>
            )}
            <Input name="address" label="Street, area or building" value={address} onChange={(e) => setAddress(e.target.value)} error={fe.address} autoComplete="street-address" />
            <Input name="landmark" label="Nearby landmark (optional)" value={landmark} onChange={(e) => setLandmark(e.target.value)} error={fe.landmark} />
            <Input name="phone" label="Phone number for the rider" type="tel" inputMode="tel" autoComplete="tel" value={phone} onChange={(e) => setPhone(e.target.value)} error={fe.phone} />
            <Input name="deliveryInstructions" label="Delivery instructions (optional)" value={instructions} onChange={(e) => setInstructions(e.target.value)} error={fe.deliveryInstructions} />
          </section>
        )}

        <section aria-labelledby="pay" className="flex flex-col gap-3">
          <h2 id="pay" className="text-xl font-semibold">How will you pay?</h2>
          {PAYMENT_METHODS.map((m) => (
            <label key={m} className={cn("flex cursor-pointer gap-3 rounded-lg border p-3", method === m ? "border-primary bg-muted" : "border-border")}>
              <input type="radio" name="paymentMethod" value={m} checked={method === m} onChange={() => setMethod(m)} className="mt-1 h-4 w-4 accent-[var(--brand-primary)]" />
              <span>
                <span className="font-medium">{PAYMENT_LABELS[m]}{m === "cash" && !dineIn ? " on delivery" : ""}</span>
                <span className="block text-sm text-muted-foreground">{PAYMENT_HELP[m]}</span>
              </span>
            </label>
          ))}
          {fe.paymentMethod && <p role="alert" className="text-sm text-danger">{fe.paymentMethod}</p>}
        </section>

        <section className="flex flex-col gap-1.5">
          <label htmlFor="special" className="text-sm font-medium">Special instructions (optional)</label>
          <textarea id="special" name="special" rows={3} maxLength={500} value={special} onChange={(e) => setSpecial(e.target.value)}
            className="rounded-lg border border-border bg-surface p-3 text-base focus-visible:outline-2 focus-visible:outline-ring" />
          {fe.special && <p role="alert" className="text-sm text-danger">{fe.special}</p>}
        </section>

        {alcohol && (
          <section className="rounded-lg border border-border bg-muted p-4">
            <p className="text-sm">{alcoholNotice}</p>
            <label className="mt-3 flex items-start gap-3">
              <input type="checkbox" name="ageConfirmed" checked={age} onChange={(e) => setAge(e.target.checked)} className="mt-1 h-4 w-4 accent-[var(--brand-primary)]" />
              <span className="text-sm font-medium">I confirm that I am 18 years or older.</span>
            </label>
          </section>
        )}
      </div>

      <aside aria-labelledby="summary" className="h-fit rounded-lg border border-border bg-surface p-4 lg:sticky lg:top-24">
        <h2 id="summary" className="text-xl font-semibold">Order summary</h2>
        {problems.length > 0 && (
          <p role="alert" className="mt-2 text-sm text-danger">
            Some items are unavailable. <Link href="/cart" className="underline">Review your cart</Link>.
          </p>
        )}
        <ul className="mt-3 flex flex-col gap-2 text-sm">
          {priced.map(({ line, item, options, total: t }) => (
            <li key={line.key} className="flex justify-between gap-3">
              <span>{line.quantity} × {item.name}{options.length ? ` (${options.map((o) => o.name).join(", ")})` : ""}</span>
              <span className="whitespace-nowrap">{formatMWK(t)}</span>
            </li>
          ))}
        </ul>
        <dl className="mt-4 flex flex-col gap-1 border-t border-border pt-3 text-sm">
          <div className="flex justify-between"><dt>Subtotal</dt><dd>{formatMWK(subtotal)}</dd></div>
          {!dineIn && <div className="flex justify-between"><dt>Delivery</dt><dd>{zoneId ? formatMWK(fee) : "Choose an area"}</dd></div>}
          <div className="flex justify-between pt-1 text-lg font-semibold"><dt>Total</dt><dd>{formatMWK(total)}</dd></div>
        </dl>
        <p className="mt-2 text-xs text-muted-foreground">The final total is confirmed when your order is placed, using current prices.</p>
        <SubmitButton className="mt-4 w-full" pendingText="Placing order…">Place order</SubmitButton>
        {blocked && <p className="mt-2 text-xs text-muted-foreground">Fix the cart to place your order.</p>}
      </aside>
    </form>
  );
}
