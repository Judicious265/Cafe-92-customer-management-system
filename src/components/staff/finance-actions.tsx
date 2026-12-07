"use client";

import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import {
  approveExpenseAction, confirmPaymentAction, recordExpenseAction, refundPaymentAction, rejectPaymentAction,
  type StaffFormState,
} from "@/lib/staff/actions";

const METHOD_LABELS: Record<string, string> = { cash: "Cash", airtel_money: "Airtel Money", tnm_mpamba: "TNM Mpamba", bank_transfer: "Bank transfer" };
const inputCls = "h-10 rounded-lg border border-border bg-surface px-3";
const Err = ({ s }: { s: StaffFormState }) => (s.error ? <p role="alert" className="rounded-lg bg-danger/10 px-3 py-2 text-sm text-danger">{s.error}</p> : null);

/** Confirm a payment. Cash needs no reference. Anything else must have the transaction reference. */
export function ConfirmPayment({ paymentId, orderNumber, method, reference }: { paymentId: string; orderNumber: string; method: string; reference?: string | null }) {
  const [state, action, pending] = useActionState<StaffFormState, FormData>(confirmPaymentAction, {});
  const id = `cf-${paymentId}`;
  return (
    <form action={action} className="mt-3 flex flex-col gap-2">
      <input type="hidden" name="paymentId" value={paymentId} />
      <label htmlFor={`${id}-m`} className="text-sm font-medium">Paid by</label>
      <select id={`${id}-m`} name="method" defaultValue={method} className={inputCls}>
        {Object.entries(METHOD_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
      </select>
      <label htmlFor={`${id}-r`} className="text-sm font-medium">Transaction reference <span className="font-normal text-muted-foreground">(not needed for cash)</span></label>
      <input id={`${id}-r`} name="reference" defaultValue={reference ?? ""} maxLength={40} autoComplete="off" className={inputCls} />
      <Button type="submit" disabled={pending} aria-label={`Confirm payment, order ${orderNumber}`}>Confirm payment received</Button>
      <Err s={state} />
    </form>
  );
}

export function RejectPayment({ paymentId, orderNumber }: { paymentId: string; orderNumber: string }) {
  const [state, action, pending] = useActionState<StaffFormState, FormData>(rejectPaymentAction, {});
  return (
    <details className="mt-2 text-sm">
      <summary className="cursor-pointer text-muted-foreground underline-offset-4 hover:underline">Payment not found or wrong</summary>
      <form action={action} className="mt-2 flex flex-col gap-2">
        <input type="hidden" name="paymentId" value={paymentId} />
        <label htmlFor={`rj-${paymentId}`} className="font-medium">Reason (the customer can try again)</label>
        <input id={`rj-${paymentId}`} name="reason" required maxLength={300} className={inputCls} />
        <Button type="submit" variant="outline" disabled={pending} aria-label={`Reject payment, order ${orderNumber}`}>Reject payment</Button>
        <Err s={state} />
      </form>
    </details>
  );
}

export function RefundPayment({ paymentId, orderNumber }: { paymentId: string; orderNumber: string }) {
  const [state, action, pending] = useActionState<StaffFormState, FormData>(refundPaymentAction, {});
  return (
    <form action={action} className="mt-3 flex flex-col gap-2">
      <input type="hidden" name="paymentId" value={paymentId} />
      <label htmlFor={`rf-${paymentId}`} className="text-sm font-medium">Reason for the refund</label>
      <input id={`rf-${paymentId}`} name="reason" required maxLength={300} className={inputCls} />
      <Button type="submit" variant="outline" disabled={pending} aria-label={`Approve refund, order ${orderNumber}`}>Approve refund (managers only)</Button>
      <Err s={state} />
    </form>
  );
}

export function ExpenseForm() {
  const [state, action, pending] = useActionState<StaffFormState, FormData>(recordExpenseAction, {});
  return (
    <form action={action} className="mt-3 grid gap-3 sm:grid-cols-2" aria-label="Record an expense">
      <div className="flex flex-col gap-1 sm:col-span-2">
        <label htmlFor="ex-desc" className="text-sm font-medium">What was it for?</label>
        <input id="ex-desc" name="description" required minLength={3} maxLength={200} className={inputCls} />
      </div>
      <div className="flex flex-col gap-1">
        <label htmlFor="ex-cat" className="text-sm font-medium">Category</label>
        <input id="ex-cat" name="category" maxLength={60} placeholder="e.g. Fuel, Supplies" className={inputCls} />
      </div>
      <div className="flex flex-col gap-1">
        <label htmlFor="ex-amt" className="text-sm font-medium">Amount (MWK)</label>
        <input id="ex-amt" name="amount" required inputMode="decimal" className={inputCls} />
      </div>
      <div className="flex flex-col gap-1">
        <label htmlFor="ex-date" className="text-sm font-medium">Date (leave empty for today)</label>
        <input id="ex-date" name="date" type="date" className={inputCls} />
      </div>
      <div className="flex items-end"><Button type="submit" disabled={pending} className="w-full">Record expense</Button></div>
      <div className="sm:col-span-2"><Err s={state} />{state.ok && <p role="status" className="text-sm text-success">Expense recorded.</p>}</div>
    </form>
  );
}

export function ApproveExpense({ expenseId, description }: { expenseId: string; description: string }) {
  const [state, action, pending] = useActionState<StaffFormState, FormData>(approveExpenseAction, {});
  return (
    <form action={action} className="inline-flex items-center gap-2">
      <input type="hidden" name="expenseId" value={expenseId} />
      <Button type="submit" size="sm" variant="outline" disabled={pending} aria-label={`Approve expense: ${description}`}>Approve</Button>
      {state.error && <span role="alert" className="text-xs text-danger">{state.error}</span>}
    </form>
  );
}
