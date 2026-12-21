import { connection } from "next/server";
import { AutoRefresh } from "@/components/common/auto-refresh";
import { AvailabilityToggle, StationActions } from "@/components/staff/station-actions";
import { createClient } from "@/lib/supabase/server";
import { cn } from "@/lib/utils";

type Item = { id: string; name: string; quantity: number; customisations: { group: string; option: string }[]; notes: string | null; prep_notes: string | null };
type Ticket = {
  order_id: string; order_number: string; type: "dine_in" | "delivery"; table: string | null; status: string; created_at: string;
  special_instructions: string | null; age_confirmed: boolean; station_state: "pending" | "preparing" | "ready";
  other_station_state: "pending" | "preparing" | "ready" | null; items: Item[];
};

// Minutes after which a ticket is flagged. Colour is never the only signal: a text label is shown too.
const WARN_MIN = 10;
const LATE_MIN = 20;

const COLUMNS = [
  { key: "pending", title: "New", hint: "Waiting to be started", bar: "border-t-accent-2" },
  { key: "preparing", title: "Preparing", hint: "On the go", bar: "border-t-accent" },
  { key: "ready", title: "Ready", hint: "Waiting to be collected", bar: "border-t-success" },
] as const;

const timeFmt = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Africa/Blantyre" });
const OTHER: Record<string, string> = { pending: "not started", preparing: "preparing", ready: "ready" };

async function currentTime() {
  await connection(); // boards are always rendered per request
  return Date.now();
}

export async function StationBoard({ station }: { station: "kitchen" | "bar" }) {
  const now = await currentTime();
  const sb = await createClient();
  const label = station === "kitchen" ? "Kitchen" : "Bar";
  const otherLabel = station === "kitchen" ? "Bar" : "Kitchen";

  const [ticketsRes, itemsRes, catsRes] = await Promise.all([
    sb.rpc("station_tickets", { p_station: station }),
    sb.from("menu_items_public").select("id, name, is_available, category_id").order("name"),
    sb.from("menu_categories").select("id, station"),
  ]);
  const tickets = ((ticketsRes.data as Ticket[] | null) ?? []);
  const stationCats = new Set((catsRes.data ?? []).filter((c) => c.station === station).map((c) => c.id));
  const stock = (itemsRes.data ?? []).filter((i) => stationCats.has(i.category_id));
  const failed = Boolean(ticketsRes.error || itemsRes.error || catsRes.error);

  return (
    <main>
      <AutoRefresh seconds={5} />
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h1 className="text-3xl font-semibold">{label} board</h1>
        <p className="text-sm text-muted-foreground" role="status">Updates every few seconds</p>
      </div>
      {failed && <p role="alert" className="mt-4 rounded-lg border border-danger/40 bg-danger/10 px-4 py-3 text-sm text-danger">Could not load the board. This page will retry.</p>}

      <div className="mt-6 grid gap-6 lg:grid-cols-3">
        {COLUMNS.map((col) => {
          const list = tickets.filter((t) => t.station_state === col.key);
          return (
            <section key={col.key} aria-labelledby={`st-${col.key}`} className={cn("rounded-xl border border-border border-t-4 bg-muted/40 p-3", col.bar)}>
              <h2 id={`st-${col.key}`} className="text-xl font-semibold">{col.title} <span className="text-muted-foreground">({list.length})</span></h2>
              <p className="text-xs text-muted-foreground">{col.hint}</p>
              <ul className="mt-3 flex flex-col gap-3">
                {list.map((t) => {
                  const mins = Math.max(0, Math.floor((now - new Date(t.created_at).getTime()) / 60000));
                  const waiting = col.key !== "ready";
                  const tone = !waiting ? "" : mins >= LATE_MIN ? "border-danger" : mins >= WARN_MIN ? "border-warning" : "";
                  return (
                    <li key={t.order_id} data-order={t.order_number} className={cn("rounded-lg border-2 bg-surface p-4 shadow-sm", tone || "border-border")}>
                      <div className="flex items-start justify-between gap-2">
                        <p className="text-2xl font-semibold">{t.type === "dine_in" ? `Table ${t.table}` : "Delivery"}</p>
                        <p className={cn("text-right text-sm font-medium", waiting && mins >= LATE_MIN && "text-danger", waiting && mins >= WARN_MIN && mins < LATE_MIN && "text-warning")}>
                          {mins} min{waiting && mins >= LATE_MIN ? " · LATE" : waiting && mins >= WARN_MIN ? " · waiting" : ""}
                        </p>
                      </div>
                      <p className="font-mono text-xs text-muted-foreground">{t.order_number} · {timeFmt.format(new Date(t.created_at))}</p>
                      <ul className="mt-3 flex flex-col gap-2">
                        {t.items.map((i) => (
                          <li key={i.id} className="text-lg">
                            <span className="font-semibold">{i.quantity} ×</span> {i.name}
                            {i.customisations.length > 0 && <span className="block text-base text-muted-foreground">{i.customisations.map((c) => c.option).join(", ")}</span>}
                            {i.notes && <span className="mt-1 block rounded bg-muted px-2 py-1 text-base font-medium">Note: {i.notes}</span>}
                            {i.prep_notes && <span className="block text-sm text-muted-foreground">Prep: {i.prep_notes}</span>}
                          </li>
                        ))}
                      </ul>
                      {t.special_instructions && <p className="mt-3 rounded bg-muted px-2 py-1 text-sm font-medium">Order note: {t.special_instructions}</p>}
                      {station === "bar" && t.age_confirmed && <p className="mt-2 text-sm font-medium">Alcohol: guest confirmed 18 or older.</p>}
                      {t.other_station_state && <p className="mt-2 text-sm text-muted-foreground">{otherLabel}: {OTHER[t.other_station_state]}</p>}
                      <StationActions orderId={t.order_id} orderNumber={t.order_number} station={station} state={t.station_state} orderStatus={t.status} />
                    </li>
                  );
                })}
                {list.length === 0 && <li className="text-sm text-muted-foreground">Nothing here.</li>}
              </ul>
            </section>
          );
        })}
      </div>

      <section aria-labelledby="stock-h" className="mt-10 max-w-xl">
        <h2 id="stock-h" className="text-xl font-semibold">Stock</h2>
        <p className="text-sm text-muted-foreground">Run out of something? Switch it off and customers stop being able to order it straight away.</p>
        <ul className="mt-3 flex flex-col gap-2">
          {stock.map((i) => <li key={i.id} className="rounded-lg border border-border bg-surface px-3 py-2"><AvailabilityToggle itemId={i.id} name={i.name} available={i.is_available} /></li>)}
          {stock.length === 0 && <li className="text-sm text-muted-foreground">No {label.toLowerCase()} items on the menu yet.</li>}
        </ul>
      </section>
    </main>
  );
}
