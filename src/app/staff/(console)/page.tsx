import type { Metadata } from "next";
import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { AccessDenied } from "@/components/staff/access-denied";
import { StaffNavIcon } from "@/components/staff/nav-icon";
import { navFor, type NavItem } from "@/lib/staff/nav";
import { ROLE_LABELS, checkStaff } from "@/lib/staff/session";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: "Home" };

function Tile({ item, big }: { item: NavItem; big: boolean }) {
  return (
    <Link
      href={item.href}
      className={cn(
        "group flex gap-4 rounded-xl border border-border bg-surface p-5 shadow-sm transition hover:-translate-y-0.5 hover:border-primary/40 hover:shadow-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
        big ? "min-h-32" : "min-h-24",
      )}
    >
      <span className={cn("flex shrink-0 items-center justify-center rounded-lg", big ? "h-12 w-12 bg-primary text-primary-foreground" : "h-10 w-10 bg-muted text-foreground")}>
        <StaffNavIcon name={item.icon} className={big ? "h-6 w-6" : "h-5 w-5"} />
      </span>
      <span className="flex flex-1 flex-col gap-1">
        <span className="flex items-center justify-between gap-2 text-lg font-semibold">
          {item.label}
          <ArrowRight aria-hidden className="h-4 w-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-1" />
        </span>
        <span className="text-sm text-muted-foreground">{item.hint}</span>
      </span>
    </Link>
  );
}

export default async function StaffHome() {
  const access = await checkStaff();
  if (!access.ok) return <AccessDenied reason={access.reason} />;
  const staff = access.staff;
  const items = navFor(staff.role);
  const primary = items.filter((i) => i.primary);
  const secondary = items.filter((i) => !i.primary);

  return (
    <main>
      <p className="text-sm font-medium uppercase tracking-wide text-accent">{ROLE_LABELS[staff.role]}</p>
      <h1 className="mt-1 text-3xl font-semibold sm:text-4xl">Hello, {staff.name}</h1>
      <p className="mt-2 max-w-2xl text-muted-foreground">
        {primary.length > 0 ? "Pick up where you left off. Your work is below." : "Your dashboard is not available yet. It arrives in a later phase."}
      </p>

      {primary.length > 0 && (
        <section aria-label="Your work" className="mt-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {primary.map((i) => <Tile key={i.href} item={i} big />)}
        </section>
      )}

      {secondary.length > 0 && (
        <section aria-labelledby="more-tools" className="mt-10">
          <h2 id="more-tools" className="mb-3 font-sans! text-sm font-semibold uppercase tracking-wide text-muted-foreground">More tools</h2>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {secondary.map((i) => <Tile key={i.href} item={i} big={false} />)}
          </div>
        </section>
      )}
    </main>
  );
}
