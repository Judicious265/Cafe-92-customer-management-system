import Link from "next/link";
import { NotificationBell } from "@/components/staff/notification-bell";
import { Button } from "@/components/ui/button";
import { staffLogoutAction } from "@/lib/staff/actions";
import { BAR_ROLES, ADMIN_ROLES, DELIVERY_ADMIN_ROLES, FINANCE_ROLES, OVERVIEW_ROLES, REPORT_ROLES, KITCHEN_ROLES, RIDER_ROLES, ROLE_LABELS, TABLE_ADMIN_ROLES, WAITER_ROLES, type Staff } from "@/lib/staff/session";

export function StaffHeader({ staff }: { staff: Staff }) {
  return (
    <header className="border-b border-border bg-surface">
      <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-x-6 gap-y-2 px-4 py-3 sm:px-6">
        <Link href="/staff" className="font-display text-xl font-semibold">Cafe 92 · Staff</Link>
        <nav aria-label="Staff" className="flex flex-wrap gap-4 text-sm">
          {OVERVIEW_ROLES.includes(staff.role) && <Link href="/staff/overview" className="underline-offset-4 hover:underline">Overview</Link>}
          {REPORT_ROLES.includes(staff.role) && <Link href="/staff/reports" className="underline-offset-4 hover:underline">Reports</Link>}
          {WAITER_ROLES.includes(staff.role) && <Link href="/staff/waiter" className="underline-offset-4 hover:underline">Dine-in orders</Link>}
          {KITCHEN_ROLES.includes(staff.role) && <Link href="/staff/kitchen" className="underline-offset-4 hover:underline">Kitchen</Link>}
          {BAR_ROLES.includes(staff.role) && <Link href="/staff/bar" className="underline-offset-4 hover:underline">Bar</Link>}
          {DELIVERY_ADMIN_ROLES.includes(staff.role) && <Link href="/staff/delivery" className="underline-offset-4 hover:underline">Deliveries</Link>}
          {FINANCE_ROLES.includes(staff.role) && <><Link href="/staff/finance" className="underline-offset-4 hover:underline">Payments</Link><Link href="/staff/finance/summary" className="underline-offset-4 hover:underline">Sales summary</Link></>}
          {RIDER_ROLES.includes(staff.role) && <Link href="/staff/rider" className="underline-offset-4 hover:underline">My deliveries</Link>}
          {TABLE_ADMIN_ROLES.includes(staff.role) && <Link href="/staff/tables" className="underline-offset-4 hover:underline">Table QR codes</Link>}
          {ADMIN_ROLES.includes(staff.role) && <Link href="/staff/admin" className="underline-offset-4 hover:underline">Administration</Link>}
        </nav>
        <div className="ml-auto flex items-center gap-3 text-sm">
          <NotificationBell role={staff.role} />
          <span>{staff.name} · <span className="text-muted-foreground">{ROLE_LABELS[staff.role]}</span></span>
          <form action={staffLogoutAction}><Button type="submit" size="sm" variant="outline">Sign out</Button></form>
        </div>
      </div>
    </header>
  );
}
