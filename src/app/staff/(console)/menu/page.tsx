import type { Metadata } from "next";
import { connection } from "next/server";
import { AccessDenied } from "@/components/staff/access-denied";
import { MenuManager } from "@/components/staff/menu-manager";
import { MENU_ROLES, checkStaff } from "@/lib/staff/session";

export const metadata: Metadata = { title: "Menu" };

export default async function StaffMenuPage() {
  const access = await checkStaff(MENU_ROLES);
  if (!access.ok) return <AccessDenied reason={access.reason} />;
  await connection();
  return (
    <main>
      <h1 className="text-3xl font-semibold">Menu</h1>
      <div className="mt-4"><MenuManager role={access.staff.role} /></div>
    </main>
  );
}
