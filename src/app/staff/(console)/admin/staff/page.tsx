import type { Metadata } from "next";
import { connection } from "next/server";
import { AccessDenied } from "@/components/staff/access-denied";
import { AdminForm } from "@/components/staff/admin-form";
import { AdminNav } from "@/components/staff/admin-nav";
import { createEmployeeAction, resetPasswordAction, updateEmployeeAction } from "@/lib/staff/admin-actions";
import type { Field } from "@/lib/staff/admin-types";
import { ADMIN_ROLES, ROLE_LABELS, checkStaff, type StaffRole } from "@/lib/staff/session";
import { createClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Staff accounts" };

type Emp = { id: string; name: string; phone: string | null; role: StaffRole; active: boolean; email: string | null; last_sign_in_at: string | null };
const roleOptions = (Object.keys(ROLE_LABELS) as StaffRole[]).map((r) => ({ value: r, label: ROLE_LABELS[r] }));
const stamp = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: "Africa/Blantyre" });

export default async function StaffAdminPage() {
  const access = await checkStaff(ADMIN_ROLES);
  if (!access.ok) return <AccessDenied reason={access.reason} />;
  await connection();
  const { data } = await (await createClient()).rpc("admin_list_employees");
  const list = (data ?? []) as Emp[];
  const editFields = (e: Emp): Field[] => [
    { name: "name", label: "Full name", required: true, defaultValue: e.name, maxLength: 80 },
    { name: "phone", label: "Phone (+265…)", type: "tel", defaultValue: e.phone },
    { name: "role", label: "Role", type: "select", required: true, defaultValue: e.role, options: roleOptions },
    { name: "active", label: "Account is active", type: "checkbox", defaultValue: e.active },
  ];
  return (
    <main>
      <h1 className="text-3xl font-semibold">Staff accounts</h1>
      <AdminNav current="/staff/admin/staff" />
      <p className="text-sm text-muted-foreground">Everyone signs in with their own account. A deactivated person is signed out and cannot sign in. You cannot change your own role or deactivate yourself, and there must always be one active administrator.</p>
      <details className="mt-4 rounded-lg border border-border bg-surface p-4">
        <summary className="cursor-pointer font-medium">Create an account</summary>
        <div className="mt-3">
          <AdminForm action={createEmployeeAction} submitLabel="Create account" idPrefix="newstaff" fields={[
            { name: "name", label: "Full name", required: true, maxLength: 80 }, { name: "email", label: "Email (used to sign in)", type: "email", required: true },
            { name: "phone", label: "Phone (+265…)", type: "tel" }, { name: "role", label: "Role", type: "select", required: true, defaultValue: "waiter", options: roleOptions },
          ]} />
        </div>
      </details>
      <ul className="mt-4 flex flex-col gap-2">
        {list.map((e) => (
          <li key={e.id} data-employee={e.email ?? e.name} className="rounded-lg border border-border bg-surface p-3">
            <details>
              <summary className="cursor-pointer">
                <span className="font-medium">{e.name}</span> <span className="text-sm text-muted-foreground">· {ROLE_LABELS[e.role] ?? e.role} · {e.email}{e.active ? "" : " · deactivated"}{e.last_sign_in_at ? ` · last sign-in ${stamp.format(new Date(e.last_sign_in_at))}` : " · never signed in"}</span>
              </summary>
              <div className="mt-3 grid gap-4 md:grid-cols-2">
                <AdminForm action={updateEmployeeAction} fields={editFields(e)} hidden={{ id: e.id }} submitLabel="Save changes" idPrefix={`emp-${e.id}`} ariaLabel={`Edit ${e.name}`} />
                <AdminForm action={resetPasswordAction} fields={[]} hidden={{ id: e.id }} submitLabel="Reset password" variant="outline" idPrefix={`pw-${e.id}`} ariaLabel={`Reset password for ${e.name}`} />
              </div>
            </details>
          </li>
        ))}
      </ul>
    </main>
  );
}
