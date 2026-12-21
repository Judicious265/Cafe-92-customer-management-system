import type { Metadata } from "next";
import Link from "next/link";
import { ArrowRight, Armchair, BookOpen, ImageIcon, MapPinned, ScrollText, Settings, ShieldCheck, UserCog, Users } from "lucide-react";
import { AccessDenied } from "@/components/staff/access-denied";
import { AdminNav } from "@/components/staff/admin-nav";
import { ADMIN_ROLES, checkStaff } from "@/lib/staff/session";

export const metadata: Metadata = { title: "Administration" };

const ICON = { menu: BookOpen, tables: Armchair, delivery: MapPinned, settings: Settings, banners: ImageIcon, staff: UserCog, roles: ShieldCheck, customers: Users, audit: ScrollText } as const;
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
        {CARDS.map(([href, title, text]) => {
          const Icon = ICON[href.split("/").pop() as keyof typeof ICON];
          return (
            <li key={href}>
              <Link href={href} className="group flex h-full gap-4 rounded-xl border border-border bg-surface p-5 shadow-sm transition hover:-translate-y-0.5 hover:border-primary/40 hover:shadow-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
                <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg bg-muted"><Icon aria-hidden className="h-5 w-5" /></span>
                <span className="flex flex-col gap-1">
                  <span className="flex items-center gap-2 text-lg font-semibold">{title}<ArrowRight aria-hidden className="h-4 w-4 text-muted-foreground transition-transform group-hover:translate-x-1" /></span>
                  <span className="text-sm text-muted-foreground">{text}</span>
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
      <div className="sr-only"><AdminNav /></div>
    </main>
  );
}
