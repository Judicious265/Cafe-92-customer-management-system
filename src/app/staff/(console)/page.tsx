import type { Metadata } from "next";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { AccessDenied } from "@/components/staff/access-denied";
import { BAR_ROLES, ADMIN_ROLES, DELIVERY_ADMIN_ROLES, FINANCE_ROLES, OVERVIEW_ROLES, REPORT_ROLES, KITCHEN_ROLES, RIDER_ROLES, ROLE_LABELS, TABLE_ADMIN_ROLES, WAITER_ROLES, checkStaff } from "@/lib/staff/session";

export const metadata: Metadata = { title: "Home" };

export default async function StaffHome() {
  const access = await checkStaff();
  if (!access.ok) return <AccessDenied reason={access.reason} />;
  const staff = access.staff;
  return (
    <main>
      <h1 className="text-3xl font-semibold">Hello, {staff.name}</h1>
      <p className="mt-1 text-muted-foreground">Signed in as {ROLE_LABELS[staff.role]}.</p>
      <div className="mt-6 flex flex-wrap gap-3">
        {OVERVIEW_ROLES.includes(staff.role) && <Button asChild><Link href="/staff/overview">Operations overview</Link></Button>}
        {REPORT_ROLES.includes(staff.role) && <Button asChild variant="outline"><Link href="/staff/reports">Reports</Link></Button>}
        {ADMIN_ROLES.includes(staff.role) && <Button asChild variant="outline"><Link href="/staff/admin">Administration</Link></Button>}
        {WAITER_ROLES.includes(staff.role) && <Button asChild><Link href="/staff/waiter">Dine-in orders</Link></Button>}
        {KITCHEN_ROLES.includes(staff.role) && <Button asChild><Link href="/staff/kitchen">Kitchen board</Link></Button>}
        {BAR_ROLES.includes(staff.role) && <Button asChild><Link href="/staff/bar">Bar board</Link></Button>}
        {DELIVERY_ADMIN_ROLES.includes(staff.role) && <Button asChild><Link href="/staff/delivery">Deliveries</Link></Button>}
        {FINANCE_ROLES.includes(staff.role) && <><Button asChild><Link href="/staff/finance">Payments</Link></Button><Button asChild variant="outline"><Link href="/staff/finance/summary">Sales summary</Link></Button></>}
        {RIDER_ROLES.includes(staff.role) && <Button asChild><Link href="/staff/rider">My deliveries</Link></Button>}
        {TABLE_ADMIN_ROLES.includes(staff.role) && <Button asChild variant="outline"><Link href="/staff/tables">Table QR codes</Link></Button>}
      </div>
      {!WAITER_ROLES.includes(staff.role) && !TABLE_ADMIN_ROLES.includes(staff.role) && !KITCHEN_ROLES.includes(staff.role) && !BAR_ROLES.includes(staff.role) && !RIDER_ROLES.includes(staff.role) && !FINANCE_ROLES.includes(staff.role) && !OVERVIEW_ROLES.includes(staff.role) && !ADMIN_ROLES.includes(staff.role) && (
        <p className="mt-6 text-sm text-muted-foreground">Your dashboard is not available yet. It arrives in a later phase.</p>
      )}
    </main>
  );
}
