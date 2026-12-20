import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { AccessDenied } from "@/components/staff/access-denied";
import { BarList } from "@/components/staff/bar-list";
import { PrintButton } from "@/components/staff/print-button";
import { PRESETS, localToday, parseRange } from "@/lib/reports/range";
import { METHOD_LABEL, SECTIONS, TYPE_LABEL, type Report, type Section } from "@/lib/reports/report";
import { REPORT_ROLES, checkStaff } from "@/lib/staff/session";
import { createClient } from "@/lib/supabase/server";
import { formatMWK } from "@/lib/utils";

export const metadata: Metadata = { title: "Reports" };

const SECTION_LABEL: Record<Section, string> = { summary: "Summary", daily: "Daily", hours: "By hour", meals: "Meals", drinks: "Drinks", categories: "Categories", waiters: "Waiters", riders: "Riders", payments: "Payments" };
const dayFmt = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
/** Hours from the first to the last one with orders, so quiet nights do not fill the chart. */
function busyHours(hours: number[]) {
  const first = hours.findIndex((n) => n > 0); const last = hours.map((n) => n > 0).lastIndexOf(true);
  if (first < 0) return [];
  return hours.slice(first, last + 1).map((n, i) => ({ label: `${String(first + i).padStart(2, "0")}:00`, value: n }));
}
const mins = (n: number | null) => (n === null || n === undefined ? "–" : `${n} min`);

function Tile({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-lg border border-border bg-surface p-3" data-kpi={label}>
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="mt-1 text-2xl font-semibold tabular-nums">{value}</dd>
      {hint && <p className="mt-1 text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}
function Card({ id, title, children }: { id: string; title: string; children: React.ReactNode }) {
  return <section aria-labelledby={id} className="break-inside-avoid rounded-lg border border-border bg-surface p-4"><h2 id={id} className="mb-3 text-lg font-semibold">{title}</h2>{children}</section>;
}

export default async function ReportsPage({ searchParams }: PageProps<"/staff/reports">) {
  const access = await checkStaff(REPORT_ROLES);
  if (!access.ok) return <AccessDenied reason={access.reason} />;
  await connection();
  const sp = await searchParams;
  const today = localToday(new Date());
  const { range, problem } = parseRange({ from: sp.from, to: sp.to, preset: sp.preset }, today);
  const { data, error } = await (await createClient()).rpc("analytics_report", { p_from: range.from, p_to: range.to });
  const r = data as Report | null;
  const qs = `from=${range.from}&to=${range.to}`;
  const activePreset = PRESETS.find((p) => { const x = parseRange({ preset: p.key }, today).range; return x.from === range.from && x.to === range.to; })?.key;

  return (
    <main className="flex flex-col gap-6">
      <div className="flex flex-wrap items-end justify-between gap-3 print:hidden">
        <h1 className="text-3xl font-semibold">Reports</h1>
        <PrintButton />
      </div>
      <h1 className="hidden text-2xl font-semibold print:block">Cafe 92 report · {range.from} to {range.to}</h1>

      <form method="get" className="flex flex-wrap items-end gap-3 rounded-lg border border-border bg-surface p-4 print:hidden" aria-label="Choose dates">
        <div className="flex flex-col gap-1"><label htmlFor="from" className="text-sm font-medium">From</label><input id="from" name="from" type="date" defaultValue={range.from} max={today} required className="h-10 rounded-lg border border-border bg-background px-3" /></div>
        <div className="flex flex-col gap-1"><label htmlFor="to" className="text-sm font-medium">To</label><input id="to" name="to" type="date" defaultValue={range.to} max={today} required className="h-10 rounded-lg border border-border bg-background px-3" /></div>
        <button type="submit" className="h-10 rounded-lg bg-primary px-4 text-primary-foreground">Show report</button>
        <nav aria-label="Quick periods" className="flex flex-wrap gap-2">
          {PRESETS.map((p) => (
            <Link key={p.key} href={`/staff/reports?preset=${p.key}`} aria-current={p.key === activePreset ? "page" : undefined}
              className={`rounded-lg border px-3 py-2 text-sm ${p.key === activePreset ? "border-primary bg-primary text-primary-foreground" : "border-border bg-background"}`}>{p.label}</Link>
          ))}
        </nav>
      </form>
      {problem && <p role="alert" className="rounded-lg border border-warning/50 bg-warning/10 px-4 py-3 text-sm">{problem} Showing the last 7 days instead.</p>}
      {error || !r ? <p role="alert" className="rounded-lg border border-danger/40 bg-danger/10 px-4 py-3 text-sm text-danger">Could not load the report. Please try again.</p> : (
        <>
          <p className="text-sm text-muted-foreground" data-period>Showing {range.from} to {range.to} (Malawi time). Revenue is money that finance has confirmed; unpaid orders are never counted as revenue.</p>
          <dl className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-5">
            <Tile label="Orders received" value={String(r.totals.received)} hint="Cancelled orders not included" />
            <Tile label="Orders completed" value={String(r.totals.completed)} hint="Served, delivered or completed" />
            <Tile label="Pending orders" value={String(r.totals.open_now)} hint="Open right now, all dates" />
            <Tile label="Cancelled orders" value={String(r.totals.cancelled)} />
            <Tile label="Total revenue" value={formatMWK(r.totals.revenue)} hint={`${r.totals.payments} confirmed payment${r.totals.payments === 1 ? "" : "s"}`} />
            <Tile label="Net revenue" value={formatMWK(r.totals.net_revenue)} hint={`After ${formatMWK(r.totals.refunds)} refunds`} />
            <Tile label="Average order" value={formatMWK(r.totals.avg_order_value)} />
            <Tile label="Average preparation" value={mins(r.totals.avg_prep_minutes)} hint="Start of cooking to ready" />
            <Tile label="Average time to serve" value={mins(r.totals.avg_serve_minutes)} hint="Dine-in, order to served" />
            <Tile label="Average delivery" value={mins(r.totals.avg_delivery_minutes)} hint="Collected to delivered" />
          </dl>
          {r.totals.unpaid_served > 0 && <p className="rounded-lg border border-warning/50 bg-warning/10 px-4 py-3 text-sm" data-unpaid>{r.totals.unpaid_served} served order{r.totals.unpaid_served === 1 ? " has" : "s have"} no confirmed payment yet. Finance can follow these up under Payments.</p>}

          <div className="grid gap-6 lg:grid-cols-2">
            <Card id="rp-daily" title="Revenue by day">
              <BarList label="Revenue by day" rows={r.daily.map((d) => ({ label: dayFmt.format(new Date(`${d.day}T00:00:00Z`)), value: Number(d.revenue), note: `${d.orders} order${d.orders === 1 ? "" : "s"}` }))} format={formatMWK} />
            </Card>
            <Card id="rp-hours" title="When customers order">
              <BarList label="Orders by hour" rows={busyHours(r.hours)} />
            </Card>
            <Card id="rp-meals" title="Popular meals">
              <BarList label="Popular meals" rows={r.meals.map((m) => ({ label: m.name, value: Number(m.quantity), note: formatMWK(m.revenue) }))} />
            </Card>
            <Card id="rp-drinks" title="Popular drinks">
              <BarList label="Popular drinks" rows={r.drinks.map((m) => ({ label: m.name, value: Number(m.quantity), note: formatMWK(m.revenue) }))} />
            </Card>
            <Card id="rp-cats" title="Top-selling categories">
              <BarList label="Categories by sales" rows={r.categories.map((c) => ({ label: c.category, value: Number(c.revenue), note: `${c.quantity} sold` }))} format={formatMWK} />
            </Card>
            <Card id="rp-cust" title="Customer ordering trends">
              <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm">
                <dt>New customers</dt><dd data-metric="new customers">{r.customers.new_customers}</dd>
                <dt>Customers who ordered</dt><dd>{r.customers.ordering_customers}</dd>
                <dt>Returning customers</dt><dd>{r.customers.returning_customers}</dd>
                <dt>Ordered more than once</dt><dd>{r.customers.repeat_in_period}</dd>
                {Object.entries(r.by_type).map(([k, v]) => <div key={k} className="col-span-2 flex justify-between"><dt>{TYPE_LABEL[k] ?? k} orders</dt><dd>{v}</dd></div>)}
                <dt>Customer ratings</dt><dd>{r.feedback.count === 0 ? "None yet" : `${r.feedback.average} / 5 (${r.feedback.count})`}</dd>
                <dt>Complaints</dt><dd>{r.feedback.complaints}</dd>
              </dl>
              <p className="mt-3 text-xs text-muted-foreground">New customers by day are in the Daily export.</p>
            </Card>
            <Card id="rp-pay" title="Payment summary">
              <BarList label="Payments by method" rows={r.payments.by_method.map((m) => ({ label: METHOD_LABEL[m.method] ?? m.method, value: Number(m.amount), note: `${m.count}` }))} format={formatMWK} />
              <p className="mt-3 text-sm">Waiting for payment now: <strong>{formatMWK(r.payments.waiting_amount)}</strong> ({r.payments.waiting_count}) · Rejected in period: {r.payments.failed}</p>
            </Card>
            <Card id="rp-waiters" title="Waiter performance">
              {r.waiters.length === 0 ? <p className="text-sm text-muted-foreground">No dine-in orders with an assigned waiter in this period.</p> : (
                <table className="w-full text-sm"><caption className="sr-only">Waiter performance</caption>
                  <thead><tr className="text-left"><th scope="col" className="p-1">Waiter</th><th scope="col" className="p-1">Orders</th><th scope="col" className="p-1">Served</th><th scope="col" className="p-1">Sales</th><th scope="col" className="p-1">Avg to serve</th></tr></thead>
                  <tbody>{r.waiters.map((w) => <tr key={w.id} data-waiter={w.name}><th scope="row" className="p-1 text-left font-normal">{w.name}</th><td className="p-1">{w.orders}</td><td className="p-1">{w.served}</td><td className="p-1">{formatMWK(w.sales)}</td><td className="p-1">{mins(w.avg_serve_minutes)}</td></tr>)}</tbody></table>
              )}
            </Card>
            <Card id="rp-riders" title="Delivery performance">
              {r.riders.length === 0 ? <p className="text-sm text-muted-foreground">No deliveries in this period.</p> : (
                <table className="w-full text-sm"><caption className="sr-only">Rider performance</caption>
                  <thead><tr className="text-left"><th scope="col" className="p-1">Rider</th><th scope="col" className="p-1">Assigned</th><th scope="col" className="p-1">Delivered</th><th scope="col" className="p-1">Failed</th><th scope="col" className="p-1">Avg time</th></tr></thead>
                  <tbody>{r.riders.map((d) => <tr key={d.id} data-rider={d.name}><th scope="row" className="p-1 text-left font-normal">{d.name}</th><td className="p-1">{d.assigned}</td><td className="p-1">{d.delivered}</td><td className="p-1">{d.failed}</td><td className="p-1">{mins(d.avg_minutes)}</td></tr>)}</tbody></table>
              )}
            </Card>
          </div>

          <section aria-labelledby="rp-export" className="rounded-lg border border-border bg-surface p-4 print:hidden">
            <h2 id="rp-export" className="text-lg font-semibold">Download for a spreadsheet (CSV)</h2>
            <p className="mb-3 text-sm text-muted-foreground">Each file covers the dates shown above. Money is in MWK as plain numbers.</p>
            <ul className="flex flex-wrap gap-2">
              {SECTIONS.map((s) => <li key={s}><a href={`/staff/reports/export?section=${s}&${qs}`} className="inline-block rounded-lg border border-border bg-background px-3 py-2 text-sm" data-export={s}>{SECTION_LABEL[s]}</a></li>)}
            </ul>
          </section>
        </>
      )}
    </main>
  );
}
