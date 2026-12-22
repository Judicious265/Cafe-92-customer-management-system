import type { Metadata } from "next";
import { connection } from "next/server";
import { AccessDenied } from "@/components/staff/access-denied";
import { AdminForm } from "@/components/staff/admin-form";
import { AdminNav } from "@/components/staff/admin-nav";
import { saveCategoryAction, saveItemAction } from "@/lib/staff/admin-actions";
import type { Field } from "@/lib/staff/admin-types";
import { ADMIN_ROLES, checkStaff } from "@/lib/staff/session";
import { createClient } from "@/lib/supabase/server";
import { formatMWK } from "@/lib/utils";

export const metadata: Metadata = { title: "Menu administration" };

type Cat = { id: string; name: string; station: string; is_alcoholic: boolean; sort_order: number; is_active: boolean };
type Item = { id: string; category_id: string; name: string; description: string | null; price: number; cost_price: number | null; image_url: string | null; prep_notes: string | null; is_available: boolean; is_special: boolean };

const catFields = (c?: Cat): Field[] => [
  { name: "name", label: "Category name", required: true, defaultValue: c?.name, maxLength: 60 },
  { name: "station", label: "Prepared at", type: "select", required: true, defaultValue: c?.station ?? "kitchen", options: [{ value: "kitchen", label: "Kitchen" }, { value: "bar", label: "Bar" }] },
  { name: "sort_order", label: "Order on the menu", type: "number", defaultValue: c?.sort_order ?? 0, help: "Lower numbers appear first." },
  { name: "is_alcoholic", label: "Contains alcohol (customers must confirm they are 18 or older)", type: "checkbox", defaultValue: c?.is_alcoholic ?? false, wide: true },
  { name: "is_active", label: "Shown on the menu", type: "checkbox", defaultValue: c?.is_active ?? true, wide: true },
];

const itemFields = (cats: Cat[], i?: Item): Field[] => [
  { name: "name", label: "Item name", required: true, defaultValue: i?.name, maxLength: 100 },
  { name: "category_id", label: "Category", type: "select", required: true, defaultValue: i?.category_id, options: cats.map((c) => ({ value: c.id, label: c.name })) },
  { name: "price", label: "Price (MWK)", type: "number", required: true, defaultValue: i?.price, step: "0.01" },
  { name: "cost_price", label: "Cost price (MWK, optional)", type: "number", defaultValue: i?.cost_price, step: "0.01", help: "Used only for profit reports. Customers never see it." },
  { name: "description", label: "Description", type: "textarea", defaultValue: i?.description, maxLength: 500 },
  { name: "image_url", label: "Photo", type: "image", imageKind: "menu", defaultValue: i?.image_url, wide: true },
  { name: "prep_notes", label: "Note for the kitchen or bar (optional)", defaultValue: i?.prep_notes, maxLength: 300, wide: true },
  { name: "is_available", label: "Available to order", type: "checkbox", defaultValue: i?.is_available ?? true },
  { name: "is_special", label: "Show as a special", type: "checkbox", defaultValue: i?.is_special ?? false },
];

export default async function MenuAdminPage() {
  const access = await checkStaff(ADMIN_ROLES);
  if (!access.ok) return <AccessDenied reason={access.reason} />;
  await connection();
  const sb = await createClient();
  const [{ data: cats }, { data: items }] = await Promise.all([
    sb.from("menu_categories").select("*").order("sort_order").order("name"),
    sb.from("menu_items").select("*").order("name"),
  ]);
  const categories = (cats ?? []) as Cat[]; const all = (items ?? []) as Item[];

  return (
    <main>
      <h1 className="text-3xl font-semibold">Menu</h1>
      <AdminNav current="/staff/admin/menu" />

      <section aria-labelledby="cat-h">
        <h2 id="cat-h" className="text-xl font-semibold">Categories</h2>
        <details className="mt-3 rounded-lg border border-border bg-surface p-4">
          <summary className="cursor-pointer font-medium">Add a category</summary>
          <div className="mt-3"><AdminForm action={saveCategoryAction} fields={catFields()} submitLabel="Add category" idPrefix="newcat" /></div>
        </details>
        <ul className="mt-3 flex flex-col gap-2">
          {categories.map((c) => (
            <li key={c.id} data-category={c.name} className="rounded-lg border border-border bg-surface p-3">
              <details>
                <summary className="cursor-pointer font-medium">
                  {c.name} <span className="text-sm font-normal text-muted-foreground">· {c.station}{c.is_alcoholic ? " · alcohol" : ""}{c.is_active ? "" : " · hidden"}</span>
                </summary>
                <div className="mt-3"><AdminForm action={saveCategoryAction} fields={catFields(c)} hidden={{ id: c.id }} submitLabel="Save category" idPrefix={`cat-${c.id}`} ariaLabel={`Edit category ${c.name}`} /></div>
              </details>
            </li>
          ))}
        </ul>
      </section>

      <section aria-labelledby="item-h" className="mt-10">
        <h2 id="item-h" className="text-xl font-semibold">Items</h2>
        {categories.length === 0 ? <p className="mt-2 text-muted-foreground">Add a category first.</p> : (
          <details className="mt-3 rounded-lg border border-border bg-surface p-4">
            <summary className="cursor-pointer font-medium">Add a menu item</summary>
            <div className="mt-3"><AdminForm action={saveItemAction} fields={itemFields(categories)} submitLabel="Add item" idPrefix="newitem" /></div>
          </details>
        )}
        {categories.map((c) => {
          const list = all.filter((i) => i.category_id === c.id);
          return (
            <div key={c.id} className="mt-6">
              <h3 className="font-semibold">{c.name} <span className="font-normal text-muted-foreground">({list.length})</span></h3>
              <ul className="mt-2 flex flex-col gap-2">
                {list.map((i) => (
                  <li key={i.id} data-item={i.name} className="rounded-lg border border-border bg-surface p-3">
                    <details>
                      <summary className="cursor-pointer">
                        <span className="font-medium">{i.name}</span> · {formatMWK(i.price)}
                        {!i.is_available && <span className="text-warning"> · unavailable</span>}{i.is_special && <span> · special</span>}
                      </summary>
                      <div className="mt-3"><AdminForm action={saveItemAction} fields={itemFields(categories, i)} hidden={{ id: i.id }} submitLabel="Save item" idPrefix={`item-${i.id}`} ariaLabel={`Edit item ${i.name}`} /></div>
                    </details>
                  </li>
                ))}
              </ul>
            </div>
          );
        })}
      </section>
    </main>
  );
}
