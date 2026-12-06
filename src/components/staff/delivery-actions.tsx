"use client";

import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { advanceOrderAction, assignDeliveryAction, riderUpdateAction, type StaffFormState } from "@/lib/staff/actions";

export type RiderChoice = { id: string; name: string; active_jobs: number };

/** Supervisor: choose a rider for an order (or change the rider). */
export function AssignRider({ orderId, orderNumber, riders, currentRiderId }: { orderId: string; orderNumber: string; riders: RiderChoice[]; currentRiderId?: string | null }) {
  const [state, action, pending] = useActionState<StaffFormState, FormData>(assignDeliveryAction, {});
  const options = riders.filter((r) => r.id !== currentRiderId);
  if (options.length === 0) return <p className="mt-3 text-sm text-muted-foreground">No other delivery riders are available. Add rider accounts in staff setup.</p>;
  return (
    <form action={action} className="mt-3 flex flex-col gap-2">
      <input type="hidden" name="orderId" value={orderId} />
      <label htmlFor={`rider-${orderId}`} className="text-sm font-medium">{currentRiderId ? "Change rider" : "Assign a rider"}</label>
      <select id={`rider-${orderId}`} name="riderId" required defaultValue="" className="h-11 rounded-lg border border-border bg-surface px-3">
        <option value="" disabled>Choose a rider</option>
        {options.map((r) => <option key={r.id} value={r.id}>{r.name} ({r.active_jobs} active)</option>)}
      </select>
      <Button type="submit" disabled={pending} aria-label={`Assign rider to order ${orderNumber}`}>{currentRiderId ? "Reassign" : "Assign rider"}</Button>
      {state.error && <p role="alert" className="rounded-lg bg-danger/10 px-3 py-2 text-sm text-danger">{state.error}</p>}
    </form>
  );
}

/** Supervisor: accept / confirm / cancel a delivery order, or complete a delivered one. */
export function DeliveryOrderSteps({ orderId, orderNumber, status }: { orderId: string; orderNumber: string; status: string }) {
  const [state, action, pending] = useActionState<StaffFormState, FormData>(advanceOrderAction, {});
  const step = status === "pending" ? { to: "received", label: "Accept order" }
    : status === "received" ? { to: "confirmed", label: "Confirm delivery order" }
    : status === "delivered" ? { to: "completed", label: "Mark completed" } : null;
  const cancellable = status === "pending" || status === "received";
  if (!step && !cancellable) return null;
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
      {cancellable && (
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

const NEXT: Record<string, { step: string; label: string } | undefined> = {
  assigned: { step: "accept", label: "Accept delivery" },
  accepted: { step: "picked_up", label: "I have collected the order" },
  picked_up: { step: "delivered", label: "Mark as delivered" },
};

/** Rider: the next step for one job, plus decline / failed-delivery with a reason. */
export function RiderJobActions({ assignmentId, orderNumber, status, orderReady }: { assignmentId: string; orderNumber: string; status: string; orderReady: boolean }) {
  const [state, action, pending] = useActionState<StaffFormState, FormData>(riderUpdateAction, {});
  const next = NEXT[status];
  if (!next) return null;
  const blocked = status === "accepted" && !orderReady;
  const problem = status === "assigned" ? { step: "decline", label: "I cannot take this delivery" } : { step: "failed", label: "Report a problem (could not deliver)" };
  return (
    <div className="mt-3 flex flex-col gap-2">
      {state.error && <p role="alert" className="rounded-lg bg-danger/10 px-3 py-2 text-sm text-danger">{state.error}</p>}
      {blocked && <p className="text-sm text-muted-foreground">Waiting for the kitchen. You can collect it when it shows as ready.</p>}
      <form action={action}>
        <input type="hidden" name="assignmentId" value={assignmentId} />
        <input type="hidden" name="step" value={next.step} />
        <Button type="submit" size="lg" className="w-full" disabled={pending || blocked} aria-label={`${next.label}, order ${orderNumber}`}>{next.label}</Button>
      </form>
      <details className="text-sm">
        <summary className="cursor-pointer text-muted-foreground underline-offset-4 hover:underline">{problem.label}</summary>
        <form action={action} className="mt-2 flex flex-col gap-2">
          <input type="hidden" name="assignmentId" value={assignmentId} />
          <input type="hidden" name="step" value={problem.step} />
          <label htmlFor={`why-${assignmentId}`} className="font-medium">Reason (required)</label>
          <input id={`why-${assignmentId}`} name="note" required maxLength={300} className="h-10 rounded-lg border border-border bg-surface px-3" />
          <Button type="submit" variant="outline" disabled={pending} aria-label={`${problem.label}, order ${orderNumber}`}>Send to supervisor</Button>
        </form>
      </details>
    </div>
  );
}
