import Link from "next/link";

const LINKS = [
  { href: "/staff/admin/menu", label: "Menu" },
  { href: "/staff/admin/tables", label: "Tables" },
  { href: "/staff/admin/delivery", label: "Delivery areas and fees" },
  { href: "/staff/admin/settings", label: "Settings" },
  { href: "/staff/admin/banners", label: "Homepage banners" },
  { href: "/staff/admin/staff", label: "Staff accounts" },
  { href: "/staff/admin/roles", label: "Roles" },
  { href: "/staff/admin/customers", label: "Customers" },
  { href: "/staff/admin/audit", label: "Audit log" },
];

export function AdminNav({ current }: { current?: string }) {
  return (
    <nav aria-label="Administration" className="-mx-4 mb-6 mt-4 flex gap-2 overflow-x-auto px-4 pb-1 sm:mx-0 sm:flex-wrap sm:overflow-visible sm:px-0">
      {LINKS.map((l) => (
        <Link key={l.href} href={l.href} aria-current={l.href === current ? "page" : undefined}
          className={`shrink-0 whitespace-nowrap rounded-lg border px-3 py-2 text-sm font-medium ${l.href === current ? "border-primary bg-primary text-primary-foreground" : "border-border bg-surface"}`}>
          {l.label}
        </Link>
      ))}
    </nav>
  );
}
