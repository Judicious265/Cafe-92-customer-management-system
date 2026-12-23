import type { Metadata } from "next";
import { connection } from "next/server";
import { AccessDenied } from "@/components/staff/access-denied";
import { AdminForm } from "@/components/staff/admin-form";
import { AdminNav } from "@/components/staff/admin-nav";
import { saveBannerAction } from "@/lib/staff/admin-actions";
import type { Field } from "@/lib/staff/admin-types";
import { ADMIN_ROLES, checkStaff } from "@/lib/staff/session";
import { createClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Homepage banners" };

type Banner = { id: string; title: string | null; description: string | null; image_url: string; cta_label: string | null; cta_url: string | null; sort_order: number; is_active: boolean; focal_x?: number | null; focal_y?: number | null };

const fields = (b?: Banner): Field[] => [
  { name: "title", label: "Title", defaultValue: b?.title, maxLength: 100 },
  { name: "image_url", label: "Banner picture", type: "image", imageKind: "banner", required: true, defaultValue: b?.image_url, focal: { x: b?.focal_x ?? null, y: b?.focal_y ?? null } },
  { name: "description", label: "Text", type: "textarea", defaultValue: b?.description, maxLength: 300 },
  { name: "cta_label", label: "Button text", defaultValue: b?.cta_label, maxLength: 40 },
  { name: "cta_url", label: "Button link", defaultValue: b?.cta_url, help: "https://… or a page on this site such as /menu" },
  { name: "sort_order", label: "Order", type: "number", defaultValue: b?.sort_order ?? 0 },
  { name: "is_active", label: "Shown on the homepage", type: "checkbox", defaultValue: b?.is_active ?? true },
];

export default async function BannersPage() {
  const access = await checkStaff(ADMIN_ROLES);
  if (!access.ok) return <AccessDenied reason={access.reason} />;
  await connection();
  const { data } = await (await createClient()).from("promotional_banners").select("*").order("sort_order");
  const list = (data ?? []) as Banner[];
  return (
    <main>
      <h1 className="text-3xl font-semibold">Homepage banners</h1>
      <AdminNav current="/staff/admin/banners" />
      <p className="text-sm text-muted-foreground">Choose a picture from your phone gallery or computer. It is resized automatically and fits both phone and desktop screens.</p>
      <details className="mt-4 rounded-lg border border-border bg-surface p-4">
        <summary className="cursor-pointer font-medium">Add a banner</summary>
        <div className="mt-3"><AdminForm action={saveBannerAction} fields={fields()} submitLabel="Add banner" idPrefix="newbanner" /></div>
      </details>
      <ul className="mt-4 flex flex-col gap-2">
        {list.map((b) => (
          <li key={b.id} data-banner={b.title ?? b.image_url} className="rounded-lg border border-border bg-surface p-3">
            <details>
              <summary className="cursor-pointer font-medium">{b.title ?? "Untitled banner"} <span className="text-sm font-normal text-muted-foreground">· {b.is_active ? "shown" : "hidden"}</span></summary>
              <div className="mt-3"><AdminForm action={saveBannerAction} fields={fields(b)} hidden={{ id: b.id }} submitLabel="Save banner" idPrefix={`banner-${b.id}`} ariaLabel={`Edit banner ${b.title ?? ""}`} /></div>
            </details>
          </li>
        ))}
        {list.length === 0 && <li className="text-muted-foreground">No banners yet.</li>}
      </ul>
    </main>
  );
}
