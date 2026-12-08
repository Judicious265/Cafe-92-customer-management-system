import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { AccessDenied } from "@/components/staff/access-denied";
import { AdminForm } from "@/components/staff/admin-form";
import { AdminNav } from "@/components/staff/admin-nav";
import { saveTableAction } from "@/lib/staff/admin-actions";
import type { Field } from "@/lib/staff/admin-types";
import { ADMIN_ROLES, checkStaff } from "@/lib/staff/session";
import { createClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Table administration" };

type Table = { id: string; label: string; seats: number | null; assigned_waiter_id: string | null; is_active: boolean };
type Emp = { id: string; name: string; role: string; active: boolean };

export default async function TablesAdminPage() {
  const access = await checkStaff(ADMIN_ROLES);
  if (!access.ok) return <AccessDenied reason={access.reason} />;
  await connection();
  const sb = await createClient();
  const [{ data: tables }, { data: emps }] = await Promise.all([sb.from("tables").select("id, label, seats, assigned_waiter_id, is_active").order("label"), sb.rpc("admin_list_employees")]);
  const waiters = ((emps ?? []) as Emp[]).filter((e) => e.role === "waiter" && e.active);
  const fields = (t?: Table): Field[] => [
    { name: "label", label: "Table name or number", required: true, defaultValue: t?.label, maxLength: 30 },
    { name: "seats", label: "Seats", type: "number", defaultValue: t?.seats },
    { name: "assigned_waiter_id", label: "Waiter", type: "select", defaultValue: t?.assigned_waiter_id ?? "", options: waiters.map((w) => ({ value: w.id, label: w.name })) },
    { name: "is_active", label: "In use", type: "checkbox", defaultValue: t?.is_active ?? true },
  ];
  const list = (tables ?? []) as Table[];
  return (
    <main>
      <h1 className="text-3xl font-semibold">Tables</h1>
      <AdminNav current="/staff/admin/tables" />
      <p className="text-sm text-muted-foreground">New orders at a table go to its assigned waiter. To print QR codes, open <Link className="underline" href="/staff/tables">table QR codes</Link>.</p>
      <details className="mt-4 rounded-lg border border-border bg-surface p-4">
        <summary className="cursor-pointer font-medium">Add a table</summary>
        <div className="mt-3"><AdminForm action={saveTableAction} fields={fields()} submitLabel="Add table" idPrefix="newtable" /></div>
      </details>
      <ul className="mt-4 flex flex-col gap-2">
        {list.map((t) => (
          <li key={t.id} data-table={t.label} className="rounded-lg border border-border bg-surface p-3">
            <details>
              <summary className="cursor-pointer font-medium">
                Table {t.label} <span className="text-sm font-normal text-muted-foreground">· {t.seats ?? "?"} seats · {waiters.find((w) => w.id === t.assigned_waiter_id)?.name ?? "no waiter"}{t.is_active ? "" : " · not in use"}</span>
              </summary>
              <div className="mt-3"><AdminForm action={saveTableAction} fields={fields(t)} hidden={{ id: t.id }} submitLabel="Save table" idPrefix={`table-${t.id}`} ariaLabel={`Edit table ${t.label}`} /></div>
            </details>
          </li>
        ))}
        {list.length === 0 && <li className="text-muted-foreground">No tables yet.</li>}
      </ul>
    </main>
  );
}
