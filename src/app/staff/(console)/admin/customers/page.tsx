import type { Metadata } from "next";
import { connection } from "next/server";
import { AccessDenied } from "@/components/staff/access-denied";
import { AdminForm } from "@/components/staff/admin-form";
import { AdminNav } from "@/components/staff/admin-nav";
import { unlockCustomerAction } from "@/lib/staff/admin-actions";
import { ADMIN_ROLES, checkStaff } from "@/lib/staff/session";
import { createClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Customers" };

type Cust = { id: string; code: string; nickname: string; phone: string; phone_verified: boolean; created_at: string; locked: boolean; failed_attempts: number; orders: number };
const stamp = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeZone: "Africa/Blantyre" });

export default async function CustomersPage({ searchParams }: PageProps<"/staff/admin/customers">) {
  const access = await checkStaff(ADMIN_ROLES);
  if (!access.ok) return <AccessDenied reason={access.reason} />;
  await connection();
  const q = String((await searchParams).q ?? "").slice(0, 40);
  const { data, error } = await (await createClient()).rpc("admin_list_customers", { p_q: q || null, p_limit: 50 });
  const list = (data ?? []) as Cust[];
  return (
    <main>
      <h1 className="text-3xl font-semibold">Customers</h1>
      <AdminNav current="/staff/admin/customers" />
      <p className="text-sm text-muted-foreground">Phone numbers are partly hidden and passwords are never shown. Use this to find an account and unlock it after too many wrong sign-in attempts.</p>
      <form method="get" role="search" className="mt-4 flex gap-2">
        <label htmlFor="q" className="sr-only">Search by nickname or customer code</label>
        <input id="q" name="q" defaultValue={q} placeholder="Nickname or code" maxLength={40} className="h-10 w-full max-w-sm rounded-lg border border-border bg-surface px-3" />
        <button type="submit" className="h-10 rounded-lg border border-border bg-surface px-4">Search</button>
      </form>
      {error && <p role="alert" className="mt-4 text-danger">Could not load customers.</p>}
      <ul className="mt-4 flex flex-col gap-2">
        {list.map((c) => (
          <li key={c.id} data-customer={c.nickname} className="rounded-lg border border-border bg-surface p-3">
            <p><span className="font-medium">{c.nickname}</span> <span className="text-sm text-muted-foreground">· {c.code} · {c.phone}{c.phone_verified ? "" : " (not verified)"} · joined {stamp.format(new Date(c.created_at))} · {c.orders} order{c.orders === 1 ? "" : "s"}</span></p>
            {c.locked && (
              <div className="mt-2">
                <p className="text-sm text-warning">Locked after {c.failed_attempts} wrong attempts.</p>
                <AdminForm action={unlockCustomerAction} fields={[]} hidden={{ id: c.id }} submitLabel="Unlock account" variant="outline" idPrefix={`unlock-${c.id}`} ariaLabel={`Unlock ${c.nickname}`} />
              </div>
            )}
          </li>
        ))}
        {list.length === 0 && !error && <li className="text-muted-foreground">No customers found.</li>}
      </ul>
    </main>
  );
}
