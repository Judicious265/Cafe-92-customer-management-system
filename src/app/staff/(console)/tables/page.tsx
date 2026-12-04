import type { Metadata } from "next";
import QRCode from "qrcode";
import { PrintButton } from "@/components/staff/print-button";
import { AccessDenied } from "@/components/staff/access-denied";
import { TABLE_ADMIN_ROLES, checkStaff } from "@/lib/staff/session";
import { createClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Table QR codes" };

export default async function TablesPage() {
  const access = await checkStaff(TABLE_ADMIN_ROLES);
  if (!access.ok) return <AccessDenied reason={access.reason} />;
  const site = (process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000").replace(/\/$/, "");
  const sb = await createClient();
  const { data: tables, error } = await sb.from("tables").select("id, label, seats, qr_token").eq("is_active", true).order("label");

  const cards = await Promise.all(
    (tables ?? []).map(async (t) => ({
      ...t,
      url: `${site}/t/${t.qr_token}`,
      png: await QRCode.toDataURL(`${site}/t/${t.qr_token}`, { margin: 1, width: 360, errorCorrectionLevel: "M" }),
    })),
  );

  return (
    <main>
      <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
        <h1 className="text-3xl font-semibold">Table QR codes</h1>
        <PrintButton />
      </div>
      <p className="mt-2 text-sm text-muted-foreground print:hidden">
        Print one for each table. Guests scan it, sign in, and their order goes straight to that table.
        {site.startsWith("http://localhost") && " The address is still localhost: set NEXT_PUBLIC_SITE_URL to your real website before printing."}
      </p>
      {error && <p role="alert" className="mt-4 text-sm text-danger">Could not load tables.</p>}
      <ul className="mt-6 grid gap-6 sm:grid-cols-2 lg:grid-cols-3 print:grid-cols-2">
        {cards.map((c) => (
          <li key={c.id} className="break-inside-avoid rounded-lg border border-border bg-white p-6 text-center text-black">
            <p className="text-sm uppercase tracking-widest">Cafe 92</p>
            <p className="text-4xl font-semibold">Table {c.label}</p>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={c.png} alt={`QR code for table ${c.label}`} width={240} height={240} className="mx-auto my-3" />
            <p className="text-sm">Scan to see the menu and order</p>
            <p className="mt-1 break-all text-xs text-gray-500 print:hidden">{c.url}</p>
          </li>
        ))}
        {cards.length === 0 && <li className="text-sm text-muted-foreground">No tables yet.</li>}
      </ul>
    </main>
  );
}
