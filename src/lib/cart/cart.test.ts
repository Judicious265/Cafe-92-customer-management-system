import assert from "node:assert/strict";
import { test } from "node:test";
import { addLine, cartCount, hasAlcohol, parseStoredCart, reconcile, removeLine, setQuantity, MAX_LINES, MAX_QTY } from "./cart.ts";
import type { MenuItem } from "../data/types.ts";

const item = (over: Partial<MenuItem> = {}): MenuItem => ({
  id: "i1", category_id: "c1", name: "Rice", description: null, price: 5000, image_url: null,
  is_available: true, is_special: false,
  customisations: [
    { id: "o1", menu_item_id: "i1", group_name: "Size", option_name: "Large", price_delta: 1000, allow_multiple: false },
    { id: "o2", menu_item_id: "i1", group_name: "Extras", option_name: "Egg", price_delta: 300, allow_multiple: true },
  ],
  ...over,
});

test("identical lines merge; different options or notes stay separate", () => {
  let c = addLine([], { itemId: "i1", quantity: 1, optionIds: ["o2", "o1"] });
  c = addLine(c, { itemId: "i1", quantity: 2, optionIds: ["o1", "o2"] });
  assert.equal(c.length, 1);
  assert.equal(c[0].quantity, 3);
  c = addLine(c, { itemId: "i1", quantity: 1, optionIds: ["o1"] });
  c = addLine(c, { itemId: "i1", quantity: 1, optionIds: ["o1"], notes: "No salt" });
  assert.equal(c.length, 3);
  assert.equal(cartCount(c), 5);
});

test("quantity is clamped and zero removes the line", () => {
  let c = addLine([], { itemId: "i1", quantity: 500 });
  assert.equal(c[0].quantity, MAX_QTY);
  c = setQuantity(c, c[0].key, 3);
  assert.equal(c[0].quantity, 3);
  assert.equal(setQuantity(c, c[0].key, 0).length, 0);
  assert.equal(removeLine(c, c[0].key).length, 0);
});

test("cart cannot exceed the line limit", () => {
  let c = [] as ReturnType<typeof addLine>;
  for (let n = 0; n < MAX_LINES + 5; n++) c = addLine(c, { itemId: `item${n}`, quantity: 1 });
  assert.equal(c.length, MAX_LINES);
});

test("stored data is validated, never trusted", () => {
  assert.deepEqual(parseStoredCart("junk"), []);
  assert.deepEqual(parseStoredCart([null, 5, { itemId: 3 }, { itemId: "a", quantity: "x", optionIds: [] }, { itemId: "a", quantity: 1, optionIds: [1] }]), []);
  const c = parseStoredCart([{ itemId: "a", quantity: 2.7, optionIds: ["z", "z"], notes: "x" }]);
  assert.equal(c.length, 1);
  assert.equal(c[0].quantity, 2);
  assert.deepEqual(c[0].optionIds, ["z"]);
});

test("pricing uses live menu prices and option charges", () => {
  const c = addLine([], { itemId: "i1", quantity: 2, optionIds: ["o1", "o2"] });
  const r = reconcile(c, [item()]);
  assert.equal(r.priced[0].unit, 6300);
  assert.equal(r.subtotal, 12600);
  assert.equal(r.problems.length, 0);
  const changed = reconcile(c, [item({ price: 6000 })]);
  assert.equal(changed.subtotal, 2 * 7300);
});

test("unavailable, removed and stale-option lines are reported as problems", () => {
  const c = [
    ...addLine([], { itemId: "i1", quantity: 1 }),
    ...addLine([], { itemId: "gone", quantity: 1 }),
    ...addLine([], { itemId: "i1", quantity: 1, optionIds: ["old"] }),
  ];
  assert.equal(reconcile(c, [item({ is_available: false })]).problems.length, 3);
  const r = reconcile(c, [item()]);
  assert.equal(r.priced.length, 1);
  assert.equal(r.problems.length, 2);
  assert.equal(r.subtotal, 5000);
});

test("alcohol detection by category", () => {
  const r = reconcile(addLine([], { itemId: "i1", quantity: 1 }), [item()]);
  assert.equal(hasAlcohol(r.priced, new Set(["c1"])), true);
  assert.equal(hasAlcohol(r.priced, new Set(["c9"])), false);
});
