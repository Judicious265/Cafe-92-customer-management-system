import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { AccessDenied } from "@/components/staff/access-denied";
import { FINANCE_ROLES, checkStaff } from "@/lib/staff/session";
import { createClient } from "@/lib/supabase/server";
import { formatMWK } from "@/lib/utils";

export const metadata: Metadata = { title: "Sales summary" };

type Summary = {
  range: string; sales_today: number; sales_week: number; sales_month: number; collected: number; payments: number;
  by_method: Record<string, number>; by_type: Record<string, number>; by_category: { category: string; amount: number }[];
  delivery_charges: number; discounts: number; refunds: number; pending_amount: number; pending_count: number;
  expenses: number; expenses_unapproved: number; item_sales: number; costed_item_sales: number; item_cost: number;
  gross_profit: number; net_after_expenses: number;
};
const RANGES = [{ key: "today", label: "Today" }, { key: "week", label: "This week" }, { key: "month", label: "This month" }] as const;
const LABEL: Record<string, string> = { cash: "Cash", airtel_money: "Airtel Money", tnm_mpamba: "TNM Mpamba", bank_transfer: "Bank transfer", dine_in: "Dine-in", delivery: "Delivery" };

function Row({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return <div className={`flex justify-between gap-4 py-1 ${strong ? "font-semibold" : ""}`}><dt>{label}</dt><dd data-metric={label}>{value}</dd></div>;
}

export default async function SummaryPage({ searchParams }: PageProps<"/staff/finance/summary">) {
  const access = await checkStaff(FINANCE_ROLES);
  if (!access.ok) return <AccessDenied reason={access.reason} />;
  await connection();
  const q = (await searchParams).range;
  const range = RANGES.some((r) => r.key === q) ? String(q) : "today";
  const sb = await createClient();
  const { data, error } = await sb.rpc("finance_summary", { p_range: range });
  const s = data as Summary | null;

  return (
    <main>
      <h1 className="text-3xl font-semibold">Sales summary</h1>
      <p className="mt-1 text-sm text-muted-foreground">Sales are money you have confirmed. Orders still waiting for payment are shown separately and are never counted as sales.</p>
      <nav aria-label="Period" className="mt-4 flex gap-2">
        {RANGES.map((r) => (
          <Link key={r.key} href={`/staff/finance/summary?range=${r.key}`} aria-current={r.key === range ? "page" : undefined}
            className={`rounded-lg border px-4 py-2 text-sm ${r.key === range ? "border-primary bg-primary text-primary-foreground" : "border-border bg-surface"}`}>{r.label}</Link>
        ))}
      </nav>
      {error || !s ? <p role="alert" className="mt-4 rounded-lg border border-danger/40 bg-danger/10 px-4 py-3 text-sm text-danger">Could not load the summary.</p> : (
        <div className="mt-6 grid gap-6 md:grid-cols-2">
          <section aria-labelledby="s-head" className="rounded-lg border border-border bg-surface p-4">
            <h2 id="s-head" className="text-lg font-semibold">Sales</h2>
            <dl className="mt-2 text-sm">
              <Row label="Today" value={formatMWK(s.sales_today)} />
              <Row label="This week" value={formatMWK(s.sales_week)} />
              <Row label="This month" value={formatMWK(s.sales_month)} />
              <Row label="Confirmed in this period" value={formatMWK(s.collected)} strong />
              <Row label="Confirmed payments" value={String(s.payments)} />
              <Row label="Delivery charges included" value={formatMWK(s.delivery_charges)} />
              <Row label="Discounts given" value={formatMWK(s.discounts)} />
              <Row label="Refunds" value={formatMWK(s.refunds)} />
              <Row label="Waiting for payment" value={`${formatMWK(s.pending_amount)} (${s.pending_count})`} />
            </dl>
          </section>
          <section aria-labelledby="s-split" className="rounded-lg border border-border bg-surface p-4">
            <h2 id="s-split" className="text-lg font-semibold">By payment method and by order type</h2>
            <dl className="mt-2 text-sm">
              {Object.entries(s.by_method).map(([k, v]) => <Row key={k} label={LABEL[k] ?? k} value={formatMWK(v)} />)}
              {Object.entries(s.by_type).map(([k, v]) => <Row key={k} label={`${LABEL[k] ?? k} sales`} value={formatMWK(v)} />)}
              {Object.keys(s.by_method).length === 0 && <p className="text-muted-foreground">Nothing confirmed in this period yet.</p>}
            </dl>
          </section>
          <section aria-labelledby="s-cat" className="rounded-lg border border-border bg-surface p-4">
            <h2 id="s-cat" className="text-lg font-semibold">Item sales by category</h2>
            <dl className="mt-2 text-sm">{s.by_category.map((c) => <Row key={c.category} label={c.category} value={formatMWK(c.amount)} />)}</dl>
          </section>
          <section aria-labelledby="s-profit" className="rounded-lg border border-border bg-surface p-4">
            <h2 id="s-profit" className="text-lg font-semibold">Costs and profit</h2>
            <dl className="mt-2 text-sm">
              <Row label="Operating expenses" value={formatMWK(s.expenses)} />
              <Row label="Net after refunds and expenses" value={formatMWK(s.net_after_expenses)} strong />
              <Row label="Gross profit on items with a cost" value={formatMWK(s.gross_profit)} />
            </dl>
            <p className="mt-2 text-xs text-muted-foreground">
              Profit covers {s.item_sales > 0 ? Math.round((s.costed_item_sales / s.item_sales) * 100) : 0}% of item sales: only items with a cost price count.
              {s.expenses_unapproved > 0 && ` ${s.expenses_unapproved} expense${s.expenses_unapproved === 1 ? " is" : "s are"} still waiting for manager approval.`}
            </p>
          </section>
        </div>
      )}
    </main>
  );
}
