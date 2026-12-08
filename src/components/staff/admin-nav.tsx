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
    <nav aria-label="Administration" className="mb-6 flex flex-wrap gap-2">
      {LINKS.map((l) => (
        <Link key={l.href} href={l.href} aria-current={l.href === current ? "page" : undefined}
          className={`rounded-lg border px-3 py-1.5 text-sm ${l.href === current ? "border-primary bg-primary text-primary-foreground" : "border-border bg-surface"}`}>
          {l.label}
        </Link>
      ))}
    </nav>
  );
}
