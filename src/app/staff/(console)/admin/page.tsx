import type { Metadata } from "next";
import Link from "next/link";
import { AccessDenied } from "@/components/staff/access-denied";
import { AdminNav } from "@/components/staff/admin-nav";
import { ADMIN_ROLES, checkStaff } from "@/lib/staff/session";

export const metadata: Metadata = { title: "Administration" };

const CARDS = [
  ["/staff/admin/menu", "Menu", "Categories, items, prices, photos and availability."],
  ["/staff/admin/tables", "Tables", "Add tables, assign waiters, open QR printing."],
  ["/staff/admin/delivery", "Delivery areas and fees", "Lilongwe areas and what each charges."],
  ["/staff/admin/settings", "Settings", "Restaurant details, hours, payment instructions, alcohol notice."],
  ["/staff/admin/banners", "Homepage banners", "Pictures and offers on the homepage."],
  ["/staff/admin/staff", "Staff accounts", "Create accounts, change roles, deactivate, reset passwords."],
  ["/staff/admin/roles", "Roles", "What each role is allowed to do."],
  ["/staff/admin/customers", "Customers", "Look up an account and unlock it."],
  ["/staff/admin/audit", "Audit log", "Who changed what, and when."],
] as const;

export default async function AdminHome() {
  const access = await checkStaff(ADMIN_ROLES);
  if (!access.ok) return <AccessDenied reason={access.reason} />;
  return (
    <main>
      <h1 className="text-3xl font-semibold">Administration</h1>
      <p className="mt-1 text-sm text-muted-foreground">Every change you make here is recorded in the audit log.</p>
      <ul className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {CARDS.map(([href, title, text]) => (
          <li key={href} className="rounded-lg border border-border bg-surface p-4">
            <Link href={href} className="text-lg font-semibold underline-offset-4 hover:underline">{title}</Link>
            <p className="mt-1 text-sm text-muted-foreground">{text}</p>
          </li>
        ))}
      </ul>
      <div className="sr-only"><AdminNav /></div>
    </main>
  );
}
