import type { Metadata } from "next";
import { connection } from "next/server";
import { AccessDenied } from "@/components/staff/access-denied";
import { AdminForm } from "@/components/staff/admin-form";
import { AdminNav } from "@/components/staff/admin-nav";
import { saveZoneAction, setFeeAction } from "@/lib/staff/admin-actions";
import { ADMIN_ROLES, checkStaff } from "@/lib/staff/session";
import { createClient } from "@/lib/supabase/server";
import { formatMWK } from "@/lib/utils";

export const metadata: Metadata = { title: "Delivery areas" };

type Zone = { id: string; name: string; is_active: boolean };
type Fee = { zone_id: string; fee: number; effective_from: string };
const stamp = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeZone: "Africa/Blantyre" });

export default async function DeliveryAdminPage() {
  const access = await checkStaff(ADMIN_ROLES);
  if (!access.ok) return <AccessDenied reason={access.reason} />;
  await connection();
  const sb = await createClient();
  const [{ data: zones }, { data: fees }] = await Promise.all([
    sb.from("delivery_zones").select("id, name, is_active").order("name"),
    sb.from("delivery_fees").select("zone_id, fee, effective_from").order("effective_from", { ascending: false }),
  ]);
  // Newest first; fees are only ever added effective immediately, so the first match is the current fee.
  const current = (zid: string) => ((fees ?? []) as Fee[]).find((f) => f.zone_id === zid);
  const list = (zones ?? []) as Zone[];
  return (
    <main>
      <h1 className="text-3xl font-semibold">Delivery areas and fees</h1>
      <AdminNav current="/staff/admin/delivery" />
      <p className="text-sm text-muted-foreground">Changing a fee adds a new fee from now on. Orders already placed keep the fee they were charged.</p>
      <details className="mt-4 rounded-lg border border-border bg-surface p-4">
        <summary className="cursor-pointer font-medium">Add a delivery area</summary>
        <div className="mt-3"><AdminForm action={saveZoneAction} fields={[{ name: "name", label: "Area name (Lilongwe)", required: true, maxLength: 60 }, { name: "is_active", label: "Delivering here", type: "checkbox", defaultValue: true }]} submitLabel="Add area" idPrefix="newzone" /></div>
      </details>
      <ul className="mt-4 flex flex-col gap-3">
        {list.map((z) => {
          const f = current(z.id);
          return (
            <li key={z.id} data-zone={z.name} className="rounded-lg border border-border bg-surface p-4">
              <p className="font-semibold">{z.name} <span className="font-normal text-muted-foreground">· {f ? `${formatMWK(f.fee)} since ${stamp.format(new Date(f.effective_from))}` : "no fee set (customers cannot order here)"}{z.is_active ? "" : " · not delivering"}</span></p>
              <div className="mt-3 grid gap-4 md:grid-cols-2">
                <AdminForm action={setFeeAction} fields={[{ name: "fee", label: "New delivery fee (MWK)", type: "number", required: true, step: "0.01" }]} hidden={{ zone_id: z.id }} submitLabel="Set fee" idPrefix={`fee-${z.id}`} ariaLabel={`Set fee for ${z.name}`} variant="outline" />
                <AdminForm action={saveZoneAction} fields={[{ name: "name", label: "Area name", required: true, defaultValue: z.name, maxLength: 60 }, { name: "is_active", label: "Delivering here", type: "checkbox", defaultValue: z.is_active }]} hidden={{ id: z.id }} submitLabel="Save area" idPrefix={`zone-${z.id}`} ariaLabel={`Edit area ${z.name}`} variant="outline" />
              </div>
            </li>
          );
        })}
        {list.length === 0 && <li className="text-muted-foreground">No delivery areas yet.</li>}
      </ul>
    </main>
  );
}
