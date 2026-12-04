"use client";

import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { advanceOrderAction, closeSessionAction, type StaffFormState } from "@/lib/staff/actions";

const NEXT: Record<string, { to: string; label: string } | undefined> = {
  pending: { to: "received", label: "Accept order" },
  received: { to: "confirmed", label: "Confirm and send to kitchen" },
  ready: { to: "served", label: "Mark as served" },
};
const CANCELLABLE = new Set(["pending", "received"]);

export function OrderActions({ orderId, status, orderNumber }: { orderId: string; status: string; orderNumber: string }) {
  const [state, action, pending] = useActionState<StaffFormState, FormData>(advanceOrderAction, {});
  const step = NEXT[status];
  if (!step && !CANCELLABLE.has(status)) return null;

  return (
    <div className="mt-3 flex flex-col gap-2">
      {state.error && <p role="alert" className="rounded-lg bg-danger/10 px-3 py-2 text-sm text-danger">{state.error}</p>}
      {step && (
        <form action={action}>
          <input type="hidden" name="orderId" value={orderId} />
          <input type="hidden" name="to" value={step.to} />
          <Button type="submit" className="w-full" disabled={pending} aria-label={`${step.label}, order ${orderNumber}`}>{step.label}</Button>
        </form>
      )}
      {CANCELLABLE.has(status) && (
        <details className="text-sm">
          <summary className="cursor-pointer text-muted-foreground underline-offset-4 hover:underline">Cancel this order</summary>
          <form action={action} className="mt-2 flex flex-col gap-2">
            <input type="hidden" name="orderId" value={orderId} />
            <input type="hidden" name="to" value="cancelled" />
            <label htmlFor={`why-${orderId}`} className="font-medium">Reason (required)</label>
            <input id={`why-${orderId}`} name="note" required maxLength={300} className="h-10 rounded-lg border border-border bg-surface px-3" />
            <Button type="submit" variant="outline" disabled={pending} aria-label={`Cancel order ${orderNumber}`}>Cancel order</Button>
          </form>
        </details>
      )}
    </div>
  );
}

export function CloseSessionButton({ sessionId, label }: { sessionId: string; label: string }) {
  const [state, action, pending] = useActionState<StaffFormState, FormData>(closeSessionAction, {});
  return (
    <form action={action} className="flex flex-col gap-1">
      <input type="hidden" name="sessionId" value={sessionId} />
      <Button type="submit" size="sm" variant="outline" disabled={pending} aria-label={`Close table ${label}`}>Close table</Button>
      {state.error && <p role="alert" className="text-xs text-danger">{state.error}</p>}
    </form>
  );
}
