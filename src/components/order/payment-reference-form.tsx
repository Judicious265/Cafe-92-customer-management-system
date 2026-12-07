"use client";

import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { submitPaymentReferenceAction, type PaymentRefState } from "@/lib/orders/actions";

export function PaymentReferenceForm({ orderId, current }: { orderId: string; current?: string | null }) {
  const [state, action, pending] = useActionState<PaymentRefState, FormData>(submitPaymentReferenceAction, {});
  return (
    <form action={action} className="mt-3 flex flex-col gap-2">
      <input type="hidden" name="orderId" value={orderId} />
      <label htmlFor="pay-ref" className="text-sm font-medium">{current ? "Wrong reference? Send it again" : "Transaction reference from your payment message"}</label>
      <input id="pay-ref" name="reference" required minLength={6} maxLength={40} autoComplete="off" defaultValue={current ?? ""}
        aria-describedby="pay-ref-help" className="h-11 rounded-lg border border-border bg-surface px-3" />
      <p id="pay-ref-help" className="text-xs text-muted-foreground">We check it against our account before your order is marked as paid.</p>
      <Button type="submit" disabled={pending}>{current ? "Update reference" : "I have paid"}</Button>
      {state.error && <p role="alert" className="rounded-lg bg-danger/10 px-3 py-2 text-sm text-danger">{state.error}</p>}
      {state.ok && <p role="status" className="text-sm text-success">Thank you. We will confirm your payment shortly.</p>}
    </form>
  );
}
