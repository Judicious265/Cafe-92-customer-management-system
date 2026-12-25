import { AdminForm } from "@/components/staff/admin-form";
import { decideMenuChangeAction, saveCategoryAction, saveItemAction, withdrawMenuChangeAction } from "@/lib/staff/admin-actions";
import type { Field } from "@/lib/staff/admin-types";
import { MENU_APPROVER_ROLES, MENU_DIRECT_ROLES, MENU_PROPOSE_ROLES, type StaffRole } from "@/lib/staff/session";
import { createClient } from "@/lib/supabase/server";
import { formatMWK } from "@/lib/utils";

type Cat = { id: string; name: string; station: string; is_alcoholic: boolean; sort_order: number; is_active: boolean };
type Item = { id: string; category_id: string; name: string; description: string | null; price: number; cost_price: number | null; image_url: string | null; prep_notes: string | null; is_available: boolean; is_special: boolean };

const catFields = (c?: Cat, suggest = false, alcohol = true): Field[] => [
  { name: "name", label: "Category name", required: true, defaultValue: c?.name, maxLength: 60 },
  ...(suggest ? [] : [{ name: "station", label: "Prepared at", type: "select" as const, required: true, defaultValue: c?.station ?? "kitchen", options: [{ value: "kitchen", label: "Kitchen" }, { value: "bar", label: "Bar" }] }]),
  { name: "sort_order", label: "Order on the menu", type: "number", defaultValue: c?.sort_order ?? 0, help: "Lower numbers appear first." },
  ...(suggest && !alcohol ? [] : [{ name: "is_alcoholic", label: "Contains alcohol (customers must confirm they are 18 or older)", type: "checkbox" as const, defaultValue: c?.is_alcoholic ?? false, wide: true }]),
  { name: "is_active", label: "Shown on the menu", type: "checkbox", defaultValue: c?.is_active ?? true, wide: true },
];

const itemFields = (cats: Cat[], i?: Item, suggest = false): Field[] => [
  { name: "name", label: "Item name", required: true, defaultValue: i?.name, maxLength: 100 },
  { name: "category_id", label: "Category", type: "select", required: true, defaultValue: i?.category_id, options: cats.map((c) => ({ value: c.id, label: c.name })) },
  { name: "price", label: "Price (MWK)", type: "number", required: true, defaultValue: i?.price, step: "0.01" },
  ...(suggest ? [] : [{ name: "cost_price", label: "Cost price (MWK, optional)", type: "number" as const, defaultValue: i?.cost_price, step: "0.01", help: "Used only for profit reports. Customers never see it." }]),
  { name: "description", label: "Description", type: "textarea", defaultValue: i?.description, maxLength: 500 },
  { name: "image_url", label: "Photo", type: "image", imageKind: "menu", defaultValue: i?.image_url, wide: true },
  { name: "prep_notes", label: "Note for the kitchen or bar (optional)", defaultValue: i?.prep_notes, maxLength: 300, wide: true },
  { name: "is_available", label: "Available to order", type: "checkbox", defaultValue: i?.is_available ?? true },
  { name: "is_special", label: "Show as a special", type: "checkbox", defaultValue: i?.is_special ?? false },
];

type Change = {
  id: string; kind: "item" | "category"; target_id: string | null; station: string; status: "pending" | "approved" | "rejected" | "withdrawn";
  payload: Record<string, unknown>; current: Record<string, unknown> | null; requested_by: string; requester: string;
  created_at: string; decided_at: string | null; decider: string | null; decision_note: string | null;
};
const when = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: "Africa/Blantyre" });
const FIELD_LABEL: Record<string, string> = { name: "Name", price: "Price", description: "Description", image_url: "Photo", prep_notes: "Kitchen/bar note", is_available: "Available", is_special: "Special", sort_order: "Order", is_active: "Shown", is_alcoholic: "Alcohol", category_id: "Category" };
const show = (k: string, v: unknown) => (k === "price" ? formatMWK(Number(v)) : k === "image_url" ? (v ? "a photo" : "none") : typeof v === "boolean" ? (v ? "yes" : "no") : v == null || v === "" ? "—" : String(v));

function Changes({ list, approver, names }: { list: Change[]; approver: boolean; names: Record<string, string> }) {
  const pending = list.filter((c) => c.status === "pending"); const recent = list.filter((c) => c.status !== "pending").slice(0, 15);
  const row = (c: Change) => {
    const keys = Object.keys(c.payload).filter((k) => k in FIELD_LABEL && (c.target_id === null || String(c.current?.[k] ?? "") !== String(c.payload[k] ?? "")));
    return (
      <li key={c.id} data-change={String(c.payload.name)} data-status={c.status} className="rounded-lg border border-border bg-surface p-3">
        <p className="font-medium">{c.target_id ? "Change to" : "New"} {c.kind}: {String(c.payload.name)} <span className="text-sm font-normal text-muted-foreground">· {c.station} · from {c.requester} · {when.format(new Date(c.created_at))}</span></p>
        <ul className="mt-1 text-sm text-muted-foreground">
          {keys.map((k) => <li key={k}>{FIELD_LABEL[k]}: {c.target_id ? <><s>{show(k, c.current?.[k])}</s> → </> : null}<strong className="text-foreground">{k === "category_id" ? (names[String(c.payload[k])] ?? "—") : show(k, c.payload[k])}</strong></li>)}
        </ul>
        {c.status === "pending" && approver && (
          <div className="mt-3 flex flex-col gap-3 sm:flex-row sm:items-start">
            <AdminForm action={decideMenuChangeAction} fields={[]} hidden={{ id: c.id, decision: "approve" }} submitLabel="Approve and save" idPrefix={`ok-${c.id}`} ariaLabel={`Approve ${String(c.payload.name)}`} />
            <AdminForm action={decideMenuChangeAction} hidden={{ id: c.id, decision: "reject" }} submitLabel="Reject" variant="outline" idPrefix={`no-${c.id}`} ariaLabel={`Reject ${String(c.payload.name)}`}
              fields={[{ name: "note", label: "Reason for rejecting", required: true, maxLength: 300 }]} />
          </div>
        )}
        {c.status === "pending" && !approver && (
          <div className="mt-2"><AdminForm action={withdrawMenuChangeAction} fields={[]} hidden={{ id: c.id }} submitLabel="Withdraw" variant="outline" idPrefix={`wd-${c.id}`} ariaLabel={`Withdraw ${String(c.payload.name)}`} /></div>
        )}
        {c.status !== "pending" && <p className="mt-1 text-sm"><strong className={c.status === "approved" ? "text-success" : c.status === "rejected" ? "text-danger" : ""}>{c.status[0].toUpperCase() + c.status.slice(1)}</strong>{c.decider ? ` by ${c.decider}` : ""}{c.decision_note ? ` — ${c.decision_note}` : ""}</p>}
      </li>
    );
  };
  return (
    <section aria-labelledby="chg-h" className="mb-10" data-changes>
      <h2 id="chg-h" className="text-xl font-semibold">{approver ? `Waiting for your approval (${pending.length})` : `Your suggestions waiting for approval (${pending.length})`}</h2>
      {pending.length === 0 ? <p className="mt-2 text-muted-foreground">Nothing is waiting.</p> : <ul className="mt-3 flex flex-col gap-3">{pending.map(row)}</ul>}
      {recent.length > 0 && <details className="mt-4"><summary className="cursor-pointer text-sm font-medium">Recent decisions ({recent.length})</summary><ul className="mt-3 flex flex-col gap-3">{recent.map(row)}</ul></details>}
    </section>
  );
}

/** The menu screen for every role that may use it: direct edits (admin, supervisor), suggestions (kitchen, bartender), approvals (manager too). */
export async function MenuManager({ role }: { role: StaffRole }) {
  const sb = await createClient();
  const direct = MENU_DIRECT_ROLES.includes(role); const suggest = MENU_PROPOSE_ROLES.includes(role); const approver = MENU_APPROVER_ROLES.includes(role);
  const [{ data: changes }, own, cats, items] = await Promise.all([
    sb.rpc("list_menu_changes"),
    suggest ? sb.rpc("menu_editor_data") : Promise.resolve({ data: null }),
    direct ? sb.from("menu_categories").select("*").order("sort_order").order("name") : Promise.resolve({ data: null }),
    direct ? sb.from("menu_items").select("*").order("name") : Promise.resolve({ data: null }),
  ]);
  const editor = own.data as { categories: Cat[]; items: Item[] } | null;
  const categories = ((direct ? cats.data : editor?.categories) ?? []) as Cat[];
  const all = ((direct ? items.data : editor?.items) ?? []) as Item[];
  const list = (Array.isArray(changes) ? changes : []) as Change[];
  const names: Record<string, string> = {};
  for (const c of categories) names[c.id] = c.name;
  if (approver && !direct) { const { data } = await sb.from("menu_categories").select("id,name"); for (const c of (data ?? []) as { id: string; name: string }[]) names[c.id] = c.name; }
  else if (approver) { /* admin and supervisor already hold every category */ }
  const catLabel = suggest ? "Suggest a" : "Add a";
  const alcohol = role === "bartender";
  const sub = (verb: string) => (suggest ? `${verb} (sent for approval)` : verb);

  return (
    <>
      {(approver || suggest) && <Changes list={list} approver={approver} names={names} />}
      {suggest && <p className="mb-6 rounded-lg border border-border bg-muted/50 p-3 text-sm" data-suggest-note>Changes you make here are <strong>not saved to the menu straight away</strong>. A manager, supervisor or administrator must approve them first. You can only change {role === "kitchen" ? "food" : "drinks"}.</p>}
      {(direct || suggest) && (
        <>
          <section aria-labelledby="cat-h">
            <h2 id="cat-h" className="text-xl font-semibold">Categories</h2>
            <details className="mt-3 rounded-lg border border-border bg-surface p-4">
              <summary className="cursor-pointer font-medium">{catLabel} category</summary>
              <div className="mt-3"><AdminForm action={saveCategoryAction} fields={catFields(undefined, suggest, alcohol)} submitLabel={sub("Add category")} idPrefix="newcat" /></div>
            </details>
            <ul className="mt-3 flex flex-col gap-2">
              {categories.map((c) => (
                <li key={c.id} data-category={c.name} className="rounded-lg border border-border bg-surface p-3">
                  <details>
                    <summary className="cursor-pointer font-medium">
                      {c.name} <span className="text-sm font-normal text-muted-foreground">· {c.station}{c.is_alcoholic ? " · alcohol" : ""}{c.is_active ? "" : " · hidden"}</span>
                    </summary>
                    <div className="mt-3"><AdminForm action={saveCategoryAction} fields={catFields(c, suggest, alcohol)} hidden={{ id: c.id }} submitLabel={sub("Save category")} idPrefix={`cat-${c.id}`} ariaLabel={`Edit category ${c.name}`} /></div>
                  </details>
                </li>
              ))}
            </ul>
          </section>

          <section aria-labelledby="item-h" className="mt-10">
            <h2 id="item-h" className="text-xl font-semibold">Items</h2>
            {categories.length === 0 ? <p className="mt-2 text-muted-foreground">Add a category first.</p> : (
              <details className="mt-3 rounded-lg border border-border bg-surface p-4">
                <summary className="cursor-pointer font-medium">{catLabel} menu item</summary>
                <div className="mt-3"><AdminForm action={saveItemAction} fields={itemFields(categories, undefined, suggest)} submitLabel={sub("Add item")} idPrefix="newitem" /></div>
              </details>
            )}
            {categories.map((c) => {
              const rows = all.filter((i) => i.category_id === c.id);
              return (
                <div key={c.id} className="mt-6">
                  <h3 className="font-semibold">{c.name} <span className="font-normal text-muted-foreground">({rows.length})</span></h3>
                  <ul className="mt-2 flex flex-col gap-2">
                    {rows.map((i) => (
                      <li key={i.id} data-item={i.name} className="rounded-lg border border-border bg-surface p-3">
                        <details>
                          <summary className="cursor-pointer">
                            <span className="font-medium">{i.name}</span> · {formatMWK(i.price)}
                            {!i.is_available && <span className="text-warning"> · unavailable</span>}{i.is_special && <span> · special</span>}
                          </summary>
                          <div className="mt-3"><AdminForm action={saveItemAction} fields={itemFields(categories, i, suggest)} hidden={{ id: i.id }} submitLabel={sub("Save item")} idPrefix={`item-${i.id}`} ariaLabel={`Edit item ${i.name}`} /></div>
                        </details>
                      </li>
                    ))}
                  </ul>
                </div>
              );
            })}
          </section>
        </>
      )}
    </>
  );
}
