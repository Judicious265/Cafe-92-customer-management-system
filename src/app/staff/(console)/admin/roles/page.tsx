import type { Metadata } from "next";
import { connection } from "next/server";
import { AccessDenied } from "@/components/staff/access-denied";
import { AdminNav } from "@/components/staff/admin-nav";
import { ADMIN_ROLES, ROLE_LABELS, checkStaff, type StaffRole } from "@/lib/staff/session";
import { createClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Roles" };

export default async function RolesPage() {
  const access = await checkStaff(ADMIN_ROLES);
  if (!access.ok) return <AccessDenied reason={access.reason} />;
  await connection();
  const sb = await createClient();
  const [{ data: roles }, { data: perms }, { data: links }] = await Promise.all([
    sb.from("roles").select("id, code").order("code"), sb.from("permissions").select("id, code, description").order("code"),
    sb.from("role_permissions").select("role_id, permission_id"),
  ]);
  const has = new Set(((links ?? []) as { role_id: string; permission_id: string }[]).map((l) => `${l.role_id}:${l.permission_id}`));
  const rs = (roles ?? []) as { id: string; code: string }[]; const ps = (perms ?? []) as { id: string; code: string; description: string }[];
  return (
    <main>
      <h1 className="text-3xl font-semibold">Roles</h1>
      <AdminNav current="/staff/admin/roles" />
      <p className="text-sm text-muted-foreground">What each role is allowed to do. The database enforces these permissions on every request. Changing which role someone has is done under Staff accounts.</p>
      <div className="mt-4 overflow-x-auto">
        <table className="w-full min-w-[40rem] border-collapse text-sm">
          <caption className="sr-only">Permissions by role</caption>
          <thead>
            <tr><th scope="col" className="border-b border-border p-2 text-left">Permission</th>
              {rs.map((r) => <th key={r.id} scope="col" className="border-b border-border p-2 text-center">{ROLE_LABELS[r.code as StaffRole] ?? r.code}</th>)}</tr>
          </thead>
          <tbody>
            {ps.map((p) => (
              <tr key={p.id}>
                <th scope="row" className="border-b border-border p-2 text-left font-normal">{p.description} <span className="text-muted-foreground">({p.code})</span></th>
                {rs.map((r) => <td key={r.id} className="border-b border-border p-2 text-center">{has.has(`${r.id}:${p.id}`) ? <span aria-label="Allowed">✓</span> : <span aria-label="Not allowed" className="text-muted-foreground">–</span>}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </main>
  );
}
