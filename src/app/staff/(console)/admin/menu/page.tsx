import type { Metadata } from "next";
import { connection } from "next/server";
import { AccessDenied } from "@/components/staff/access-denied";
import { AdminNav } from "@/components/staff/admin-nav";
import { MenuManager } from "@/components/staff/menu-manager";
import { ADMIN_ROLES, checkStaff } from "@/lib/staff/session";

export const metadata: Metadata = { title: "Menu administration" };

export default async function MenuAdminPage() {
  const access = await checkStaff(ADMIN_ROLES);
  if (!access.ok) return <AccessDenied reason={access.reason} />;
  await connection();
  return (
    <main>
      <h1 className="text-3xl font-semibold">Menu</h1>
      <AdminNav current="/staff/admin/menu" />
      <MenuManager role={access.staff.role} />
    </main>
  );
}
