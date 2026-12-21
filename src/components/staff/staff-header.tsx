import { Suspense } from "react";
import Image from "next/image";
import Link from "next/link";
import { NotificationBell } from "@/components/staff/notification-bell";
import { StaffNav } from "@/components/staff/staff-nav";
import { Button } from "@/components/ui/button";
import { navFor } from "@/lib/staff/nav";
import { staffLogoutAction } from "@/lib/staff/actions";
import { ROLE_LABELS, type Staff } from "@/lib/staff/session";

export function StaffHeader({ staff }: { staff: Staff }) {
  const items = navFor(staff.role);
  return (
    <header className="sticky top-0 z-30 border-b border-border bg-surface/95 backdrop-blur">
      <div className="mx-auto flex max-w-7xl flex-col gap-2 px-4 py-2 sm:px-6 lg:flex-row lg:items-center lg:gap-6">
        <div className="flex items-center justify-between gap-3 lg:contents">
          <Link href="/staff" className="flex shrink-0 items-center gap-2" aria-label="Cafe 92 staff home">
            <Image src="/logo.jpg" alt="" width={32} height={32} className="rounded-full" />
            <span className="font-display text-lg font-semibold">Cafe 92 · Staff</span>
          </Link>
          <div className="flex items-center gap-2 text-sm lg:order-last lg:ml-auto lg:gap-3">
            <NotificationBell role={staff.role} />
            <p className="hidden text-right leading-tight sm:block">
              <span className="block font-medium">{staff.name}</span>
              <span className="block text-xs text-muted-foreground">{ROLE_LABELS[staff.role]}</span>
            </p>
            <form action={staffLogoutAction}><Button type="submit" size="sm" variant="outline">Sign out</Button></form>
          </div>
        </div>
        {items.length > 0 && <Suspense fallback={null}><StaffNav items={items} /></Suspense>}
      </div>
    </header>
  );
}
