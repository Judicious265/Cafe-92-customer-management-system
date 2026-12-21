"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { StaffNavIcon } from "@/components/staff/nav-icon";
import type { NavItem } from "@/lib/staff/nav";
import { cn } from "@/lib/utils";

/**
 * The staff navigation row. It scrolls sideways on a phone instead of wrapping onto several lines,
 * and marks the page you are on (text and underline, not colour alone).
 */
export function StaffNav({ items }: { items: NavItem[] }) {
  const path = usePathname();
  // The longest matching href wins, so /staff/finance/summary does not also light up /staff/finance.
  const current = items
    .filter((i) => path === i.href || path.startsWith(`${i.href}/`))
    .sort((a, b) => b.href.length - a.href.length)[0]?.href;

  return (
    <nav aria-label="Staff" className="-mx-4 overflow-x-auto px-4 sm:mx-0 sm:px-0">
      <ul className="flex w-max min-w-full items-center gap-1 sm:w-auto">
        {items.map((i) => {
          const active = i.href === current;
          return (
            <li key={i.href}>
              <Link
                href={i.href}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "flex h-10 items-center gap-2 whitespace-nowrap rounded-lg px-3 text-sm font-medium transition-colors",
                  active ? "bg-primary text-primary-foreground" : "text-foreground/80 hover:bg-muted hover:text-foreground",
                )}
              >
                <StaffNavIcon name={i.icon} className="h-4 w-4 shrink-0" />
                {i.label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
