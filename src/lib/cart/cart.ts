// Pure cart logic (no browser or server APIs) so it can be unit-tested.
// The cart only stores WHAT the customer chose (item, options, quantity, note). Prices are
// always recomputed from the live menu for display, and again by the database when the order is placed.
import type { MenuItem } from "@/lib/data/types";

export const MAX_QTY = 20;
export const MAX_LINES = 30;
export const MAX_NOTE = 200;

export type CartLine = {
  key: string;
  itemId: string;
  quantity: number;
  optionIds: string[];
  notes: string;
};

export type NewLine = { itemId: string; quantity: number; optionIds?: string[]; notes?: string };

export function lineKey(itemId: string, optionIds: string[], notes: string): string {
  return [itemId, [...optionIds].sort().join("+"), notes.trim().toLowerCase()].join("|");
}

const clampQty = (n: number) => Math.min(MAX_QTY, Math.max(1, Math.floor(n)));

/** Adds a line, merging with an identical one (same item, options and note). */
export function addLine(lines: CartLine[], add: NewLine): CartLine[] {
  const optionIds = [...new Set(add.optionIds ?? [])].sort();
  const notes = (add.notes ?? "").trim().slice(0, MAX_NOTE);
  const key = lineKey(add.itemId, optionIds, notes);
  const existing = lines.find((l) => l.key === key);
  if (existing) {
    return lines.map((l) => (l.key === key ? { ...l, quantity: clampQty(l.quantity + add.quantity) } : l));
  }
  if (lines.length >= MAX_LINES) return lines;
  return [...lines, { key, itemId: add.itemId, quantity: clampQty(add.quantity), optionIds, notes }];
}

export function setQuantity(lines: CartLine[], key: string, quantity: number): CartLine[] {
  if (!Number.isFinite(quantity) || quantity < 1) return lines.filter((l) => l.key !== key);
  return lines.map((l) => (l.key === key ? { ...l, quantity: clampQty(quantity) } : l));
}

export const removeLine = (lines: CartLine[], key: string): CartLine[] => lines.filter((l) => l.key !== key);

export const cartCount = (lines: CartLine[]): number => lines.reduce((n, l) => n + l.quantity, 0);

/** Reads whatever is in storage defensively: anything malformed is dropped, never trusted. */
export function parseStoredCart(value: unknown): CartLine[] {
  if (!Array.isArray(value)) return [];
  const out: CartLine[] = [];
  for (const v of value) {
    if (!v || typeof v !== "object") continue;
    const r = v as Record<string, unknown>;
    if (typeof r.itemId !== "string" || !Array.isArray(r.optionIds) || !r.optionIds.every((o) => typeof o === "string")) continue;
    const quantity = Number(r.quantity);
    if (!Number.isFinite(quantity)) continue;
    const next = addLine(out, {
      itemId: r.itemId,
      quantity,
      optionIds: r.optionIds as string[],
      notes: typeof r.notes === "string" ? r.notes : "",
    });
    out.splice(0, out.length, ...next);
  }
  return out;
}

export type PricedLine = {
  line: CartLine;
  item: MenuItem;
  options: { group: string; name: string; delta: number }[];
  unit: number;
  total: number;
};
export type CartProblem = { line: CartLine; name: string | null; reason: string };

/** Matches cart lines against the current menu. Lines that can no longer be ordered are reported, not hidden. */
export function reconcile(lines: CartLine[], items: MenuItem[]): { priced: PricedLine[]; problems: CartProblem[]; subtotal: number } {
  const byId = new Map(items.map((i) => [i.id, i]));
  const priced: PricedLine[] = [];
  const problems: CartProblem[] = [];
  for (const line of lines) {
    const item = byId.get(line.itemId);
    if (!item) { problems.push({ line, name: null, reason: "This item is no longer on the menu." }); continue; }
    if (!item.is_available) { problems.push({ line, name: item.name, reason: "Currently unavailable." }); continue; }
    const options: PricedLine["options"] = [];
    let missing = false;
    for (const id of line.optionIds) {
      const c = item.customisations.find((x) => x.id === id);
      if (!c) { missing = true; break; }
      options.push({ group: c.group_name, name: c.option_name, delta: c.price_delta });
    }
    if (missing) { problems.push({ line, name: item.name, reason: "An option you chose is no longer available." }); continue; }
    const unit = item.price + options.reduce((n, o) => n + o.delta, 0);
    priced.push({ line, item, options, unit, total: unit * line.quantity });
  }
  return { priced, problems, subtotal: priced.reduce((n, p) => n + p.total, 0) };
}

/** True if any priced line belongs to an alcoholic category (checkout then asks for age confirmation). */
export function hasAlcohol(priced: PricedLine[], alcoholicCategoryIds: Set<string>): boolean {
  return priced.some((p) => alcoholicCategoryIds.has(p.item.category_id));
}
