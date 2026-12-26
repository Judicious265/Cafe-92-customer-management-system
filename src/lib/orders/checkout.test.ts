import assert from "node:assert/strict";
import { test } from "node:test";
import { friendlyOrderError, parseCheckout } from "./checkout.ts";

const U1 = "11111111-1111-4111-8111-111111111111";
const U2 = "22222222-2222-4222-8222-222222222222";
const form = (over: Record<string, string> = {}) => {
  const base: Record<string, string> = {
    idempotencyKey: "abcdefgh-1234", type: "delivery", paymentMethod: "cash", zoneId: U2,
    address: "Area 47, Sector 3", phone: "0991 234 567",
    locConfirmed: "1", locSource: "gps", locLat: "-13.9626", locLng: "33.7741",
    cart: JSON.stringify([{ itemId: U1, quantity: 2, optionIds: [U2], notes: " no salt " }]),
    ...over,
  };
  return (k: string) => base[k] ?? "";
};

test("valid delivery request is normalised", () => {
  const r = parseCheckout(form());
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.equal(r.data.delivery_phone, "+265991234567");
  assert.equal(r.data.items[0].notes, "no salt");
  assert.equal(r.data.age_confirmed, false);
});

test("age confirmation is only true when the box is ticked", () => {
  const r = parseCheckout(form({ ageConfirmed: "on" }));
  assert.ok(r.ok && r.data.age_confirmed);
});

test("client-sent prices are ignored (not part of the request)", () => {
  const r = parseCheckout(form({ cart: JSON.stringify([{ itemId: U1, quantity: 1, optionIds: [], price: 1, total: 1 }]) }));
  assert.ok(r.ok);
  if (r.ok) assert.deepEqual(Object.keys(r.data.items[0]).sort(), ["menu_item_id", "notes", "option_ids", "quantity"]);
});

test("bad carts are refused", () => {
  for (const cart of ["", "[]", "not json", JSON.stringify([{ itemId: "x", quantity: 1, optionIds: [] }]),
    JSON.stringify([{ itemId: U1, quantity: 0, optionIds: [] }]), JSON.stringify([{ itemId: U1, quantity: 99, optionIds: [] }]),
    JSON.stringify([{ itemId: U1, quantity: 1.5, optionIds: [] }]), JSON.stringify([{ itemId: U1, quantity: 1, optionIds: ["nope"] }])]) {
    assert.equal(parseCheckout(form({ cart })).ok, false, cart);
  }
});

test("delivery needs zone, address and a Malawi mobile number", () => {
  const r = parseCheckout(form({ zoneId: "", address: "x", phone: "12345" }));
  assert.ok(!r.ok);
  if (!r.ok) assert.deepEqual(Object.keys(r.fieldErrors).sort(), ["address", "phone", "zoneId"]);
});

test("delivery always needs a confirmed location: a pin, or written directions as the fallback", () => {
  const none = parseCheckout(form({ locConfirmed: "", locSource: "", locLat: "", locLng: "" }));
  assert.ok(!none.ok && none.fieldErrors.location);
  const pinOnly = parseCheckout(form({ address: "" }));
  assert.ok(pinOnly.ok && pinOnly.data.location?.latitude === -13.9626 && pinOnly.data.delivery_address === "");
  const fallback = parseCheckout(form({ locSource: "written", locLat: "", locLng: "" }));
  assert.ok(fallback.ok && fallback.data.location?.latitude === null);
  const fallbackNoText = parseCheckout(form({ locSource: "written", locLat: "", locLng: "", address: "" }));
  assert.ok(!fallbackNoText.ok && fallbackNoText.fieldErrors.location && fallbackNoText.fieldErrors.address);
  const far = parseCheckout(form({ locLat: "-15.78", locLng: "35.0" }));
  assert.ok(!far.ok && /outside our Lilongwe/.test(far.fieldErrors.location));
});

test("dine-in needs a table token and ignores delivery fields", () => {
  const bad = parseCheckout(form({ type: "dine_in" }));
  assert.ok(!bad.ok);
  const good = parseCheckout(form({ type: "dine_in", tableToken: "abc123" }));
  assert.ok(good.ok);
  if (good.ok) assert.equal(good.data.delivery_address, undefined);
});

test("payment method and key are checked", () => {
  assert.equal(parseCheckout(form({ paymentMethod: "bitcoin" })).ok, false);
  assert.equal(parseCheckout(form({ idempotencyKey: "short" })).ok, false);
  assert.equal(parseCheckout(form({ type: "pickup" })).ok, false);
});

test("only our own database messages are shown to customers", () => {
  assert.equal(friendlyOrderError("C92: Your cart is empty."), "Your cart is empty.");
  assert.ok(!friendlyOrderError('duplicate key value violates unique constraint "x"').includes("duplicate"));
  assert.ok(friendlyOrderError(undefined).includes("try again"));
});
