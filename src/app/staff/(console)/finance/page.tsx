import type { Metadata } from "next";
import { connection } from "next/server";
import { AutoRefresh } from "@/components/common/auto-refresh";
import { AccessDenied } from "@/components/staff/access-denied";
import { ApproveExpense, ConfirmPayment, ExpenseForm, RefundPayment, RejectPayment } from "@/components/staff/finance-actions";
import { FINANCE_ROLES, checkStaff } from "@/lib/staff/session";
import { createClient } from "@/lib/supabase/server";
import { formatMWK } from "@/lib/utils";

export const metadata: Metadata = { title: "Payments" };

type Awaiting = { payment_id: string; order_number: string; method: string; reference: string; amount: number; order_status: string; type: string; customer: string; submitted_at: string };
type Due = { payment_id: string; order_number: string; method: string; amount: number; order_status: string; type: string; customer: string };
type Refund = { payment_id: string; order_number: string; method: string; amount: number; reference: string | null };
type Tx = { kind: string; amount: number; method: string; order_number: string; reference: string | null; at: string };
type Expense = { id: string; description: string; category: string | null; amount: number; incurred_on: string; approved: boolean; recorded_by: string };
type Board = { awaiting: Awaiting[]; due: Due[]; refund_due: Refund[]; recent: Tx[]; expenses: Expense[]; upcoming_count: number };

const LABEL: Record<string, string> = { cash: "Cash", airtel_money: "Airtel Money", tnm_mpamba: "TNM Mpamba", bank_transfer: "Bank transfer" };
const KIND: Record<string, string> = { charge: "Payment confirmed", rejected: "Payment rejected", refund: "Refunded" };
const stamp = new Intl.DateTimeFormat("en-GB", { dateStyle: "short", timeStyle: "short", timeZone: "Africa/Blantyre" });

export default async function FinancePage() {
  const access = await checkStaff(FINANCE_ROLES);
  if (!access.ok) return <AccessDenied reason={access.reason} />;
  await connection();
  const isManager = access.staff.role === "manager";
  const sb = await createClient();
  const { data, error } = await sb.rpc("finance_board");
  const b = (data as Board | null) ?? { awaiting: [], due: [], refund_due: [], recent: [], expenses: [], upcoming_count: 0 };

  return (
    <main>
      <AutoRefresh seconds={10} />
      <h1 className="text-3xl font-semibold">Payments</h1>
      <p className="mt-1 text-sm text-muted-foreground">
        Confirm a payment only after you have seen it: cash in hand, or the message or statement line for Airtel Money, TNM Mpamba and bank transfers.
        {b.upcoming_count > 0 && ` ${b.upcoming_count} more order${b.upcoming_count === 1 ? " is" : "s are"} still being prepared or delivered.`}
      </p>
      {error && <p role="alert" className="mt-4 rounded-lg border border-danger/40 bg-danger/10 px-4 py-3 text-sm text-danger">Could not load payments. This page will retry.</p>}

      <div className="mt-6 grid gap-6 lg:grid-cols-3">
        <section aria-labelledby="fin-await">
          <h2 id="fin-await" className="text-xl font-semibold">To verify <span className="text-muted-foreground">({b.awaiting.length})</span></h2>
          <p className="text-xs text-muted-foreground">Customers who say they have paid</p>
          <ul className="mt-3 flex flex-col gap-3">
            {b.awaiting.map((p) => (
              <li key={p.payment_id} data-order={p.order_number} className="rounded-lg border-2 border-border bg-surface p-4">
                <p className="font-mono text-sm font-semibold">{p.order_number}</p>
                <p className="text-lg font-semibold">{formatMWK(p.amount)}</p>
                <p className="text-sm">{LABEL[p.method]} · reference <span className="font-mono" data-reference>{p.reference}</span></p>
                <p className="text-xs text-muted-foreground">{p.customer} · {p.type === "delivery" ? "delivery" : "dine-in"} · order {p.order_status.replace(/_/g, " ")} · sent {stamp.format(new Date(p.submitted_at))}</p>
                <ConfirmPayment paymentId={p.payment_id} orderNumber={p.order_number} method={p.method} reference={p.reference} />
                <RejectPayment paymentId={p.payment_id} orderNumber={p.order_number} />
              </li>
            ))}
          </ul>
        </section>

        <section aria-labelledby="fin-due">
          <h2 id="fin-due" className="text-xl font-semibold">Served, not yet paid <span className="text-muted-foreground">({b.due.length})</span></h2>
          <p className="text-xs text-muted-foreground">Record cash or the payment details</p>
          <ul className="mt-3 flex flex-col gap-3">
            {b.due.map((p) => (
              <li key={p.payment_id} data-order={p.order_number} className="rounded-lg border-2 border-border bg-surface p-4">
                <p className="font-mono text-sm font-semibold">{p.order_number}</p>
                <p className="text-lg font-semibold">{formatMWK(p.amount)}</p>
                <p className="text-xs text-muted-foreground">{p.customer} · {p.type === "delivery" ? "delivery" : "dine-in"} · {p.order_status} · chosen: {LABEL[p.method]}</p>
                <ConfirmPayment paymentId={p.payment_id} orderNumber={p.order_number} method={p.method} />
              </li>
            ))}
          </ul>
        </section>

        <section aria-labelledby="fin-refund">
          <h2 id="fin-refund" className="text-xl font-semibold">Refund due <span className="text-muted-foreground">({b.refund_due.length})</span></h2>
          <p className="text-xs text-muted-foreground">Cancelled after payment was confirmed</p>
          <ul className="mt-3 flex flex-col gap-3">
            {b.refund_due.map((p) => (
              <li key={p.payment_id} data-order={p.order_number} className="rounded-lg border-2 border-border bg-surface p-4">
                <p className="font-mono text-sm font-semibold">{p.order_number}</p>
                <p className="text-lg font-semibold">{formatMWK(p.amount)}</p>
                <p className="text-xs text-muted-foreground">{LABEL[p.method]}{p.reference ? ` · ${p.reference}` : ""}</p>
                {isManager ? <RefundPayment paymentId={p.payment_id} orderNumber={p.order_number} /> : <p className="mt-2 text-sm text-muted-foreground">A manager must approve this refund.</p>}
              </li>
            ))}
          </ul>
        </section>
      </div>

      <section aria-labelledby="fin-exp" className="mt-10">
        <h2 id="fin-exp" className="text-xl font-semibold">Expenses</h2>
        <ExpenseForm />
        <ul className="mt-4 flex flex-col divide-y divide-border text-sm">
          {b.expenses.map((e) => (
            <li key={e.id} data-expense={e.description} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <span>{e.incurred_on} · {e.description}{e.category ? ` (${e.category})` : ""} · {e.recorded_by}</span>
              <span className="flex items-center gap-3">
                <strong>{formatMWK(e.amount)}</strong>
                {e.approved ? <span className="text-success">approved</span> : isManager ? <ApproveExpense expenseId={e.id} description={e.description} /> : <span className="text-warning">awaiting approval</span>}
              </span>
            </li>
          ))}
        </ul>
      </section>

      <section aria-labelledby="fin-tx" className="mt-10">
        <h2 id="fin-tx" className="text-xl font-semibold">Recent transactions</h2>
        <ul className="mt-3 flex flex-col divide-y divide-border text-sm">
          {b.recent.map((t, i) => (
            <li key={i} className="flex flex-wrap justify-between gap-2 py-2">
              <span>{stamp.format(new Date(t.at))} · {KIND[t.kind] ?? t.kind} · {t.order_number} · {LABEL[t.method]}{t.reference ? ` · ${t.reference}` : ""}</span>
              <strong>{t.kind === "refund" ? "−" : ""}{formatMWK(t.amount)}</strong>
            </li>
          ))}
        </ul>
      </section>
    </main>
  );
}
