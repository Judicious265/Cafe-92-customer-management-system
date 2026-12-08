import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { AccessDenied } from "@/components/staff/access-denied";
import { AdminNav } from "@/components/staff/admin-nav";
import { ADMIN_ROLES, checkStaff } from "@/lib/staff/session";
import { createClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Audit log" };

type Row = { id: number; at: string; actor: string; action: string; entity: string; entity_id: string | null; before: Record<string, unknown> | null; after: Record<string, unknown> | null };
const stamp = new Intl.DateTimeFormat("en-GB", { dateStyle: "short", timeStyle: "medium", timeZone: "Africa/Blantyre" });
const FILTERS = [["", "Everything"], ["config.", "Configuration changes"], ["payment.", "Payments"], ["expense.", "Expenses"], ["order.", "Orders"], ["customer.", "Customers"], ["staff.", "Staff"]] as const;

function changes(r: Row): string {
  const a = r.after ?? {}; const b = r.before ?? {};
  const keys = Object.keys({ ...b, ...a }).filter((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k]));
  if (r.before && r.after) return keys.map((k) => `${k}: ${JSON.stringify(b[k]) ?? "–"} → ${JSON.stringify(a[k]) ?? "–"}`).join("; ");
  const only = r.after ?? r.before ?? {};
  return Object.entries(only).filter(([, v]) => v !== null).slice(0, 6).map(([k, v]) => `${k}: ${JSON.stringify(v)}`).join("; ");
}

export default async function AuditPage({ searchParams }: PageProps<"/staff/admin/audit">) {
  const access = await checkStaff(ADMIN_ROLES);
  if (!access.ok) return <AccessDenied reason={access.reason} />;
  await connection();
  const sp = await searchParams;
  const prefix = FILTERS.some(([v]) => v === sp.prefix) ? String(sp.prefix) : "";
  const before = /^\d{1,15}$/.test(String(sp.before ?? "")) ? Number(sp.before) : null;
  const { data, error } = await (await createClient()).rpc("admin_audit", { p_prefix: prefix || null, p_limit: 50, p_before: before });
  const rows = (data ?? []) as Row[];
  const next = rows.length === 50 ? rows[rows.length - 1].id : null;
  return (
    <main>
      <h1 className="text-3xl font-semibold">Audit log</h1>
      <AdminNav current="/staff/admin/audit" />
      <nav aria-label="Filter" className="mb-4 flex flex-wrap gap-2">
        {FILTERS.map(([v, label]) => (
          <Link key={v} href={v ? `/staff/admin/audit?prefix=${v}` : "/staff/admin/audit"} aria-current={v === prefix ? "page" : undefined}
            className={`rounded-lg border px-3 py-1.5 text-sm ${v === prefix ? "border-primary bg-primary text-primary-foreground" : "border-border bg-surface"}`}>{label}</Link>
        ))}
      </nav>
      {error && <p role="alert" className="text-danger">Could not load the audit log.</p>}
      <ol className="flex flex-col divide-y divide-border text-sm">
        {rows.map((r) => (
          <li key={r.id} data-audit={r.action} className="py-2">
            <p><span className="text-muted-foreground">{stamp.format(new Date(r.at))}</span> · <strong>{r.actor}</strong> · {r.action} · {r.entity}</p>
            {changes(r) && <p className="break-words text-xs text-muted-foreground">{changes(r).slice(0, 500)}</p>}
          </li>
        ))}
        {rows.length === 0 && !error && <li className="py-2 text-muted-foreground">Nothing recorded yet.</li>}
      </ol>
      {next && <p className="mt-4"><Link className="underline" href={`/staff/admin/audit?${prefix ? `prefix=${prefix}&` : ""}before=${next}`}>Older entries</Link></p>}
    </main>
  );
}
