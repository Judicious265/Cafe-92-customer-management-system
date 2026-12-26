import assert from "node:assert/strict";
import { test } from "node:test";
import { LILONGWE_BOUNDS, locationBadge, navigationUrl, parseLocationFields, parseMapsLink } from "./location.ts";

const ok = (s: string) => { const r = parseMapsLink(s); assert.ok(r.ok, `expected coordinates in ${s}`); return r; };

test("reads coordinates from the usual Google Maps link shapes", () => {
  assert.deepEqual(pick(ok("https://www.google.com/maps?q=-13.962600,33.774100")), [-13.9626, 33.7741]);
  assert.deepEqual(pick(ok("https://www.google.com/maps/place/Cafe+92/@-13.9871,33.7838,17z/data=!3m1!4b1")), [-13.9871, 33.7838]);
  assert.deepEqual(pick(ok("https://www.google.com/maps/place/X/@-13.9,33.7,17z/data=!4m5!3d-13.98123!4d33.78456")), [-13.98123, 33.78456]);
  assert.deepEqual(pick(ok("https://maps.google.com/?ll=-13.95,33.77&z=16")), [-13.95, 33.77]);
  assert.deepEqual(pick(ok("https://www.google.com/maps/dir/?api=1&destination=-13.97,33.78")), [-13.97, 33.78]);
  assert.deepEqual(pick(ok("google.com/maps?q=-13.96,33.77")), [-13.96, 33.77]);
  assert.deepEqual(pick(ok("-13.9626, 33.7741")), [-13.9626, 33.7741]);
});
test("short links are flagged for server-side resolving, not opened", () => {
  const r = parseMapsLink("https://maps.app.goo.gl/AbC123xyz");
  assert.ok(!r.ok && r.reason === "short");
});
test("anything that is not a Google Maps link is rejected", () => {
  for (const bad of ["https://evil.example/maps?q=-13.9,33.7", "https://google.com.evil.example/maps?q=-13.9,33.7", "javascript:alert(1)", "ftp://www.google.com/maps?q=-13,33",
    "https://user:pw@www.google.com/maps?q=-13,33", "not a link", "", "https://www.google.com/search?q=-13.9,33.7", "99,200", "x".repeat(2000)]) {
    assert.equal(parseMapsLink(bad).ok, false, bad);
  }
  const none = parseMapsLink("https://www.google.com/maps/place/Somewhere");
  assert.ok(!none.ok && none.reason === "no_coordinates");
});
test("navigation link is the Google Maps directions URL with encoded coordinates", () => {
  assert.equal(navigationUrl(-13.9626, 33.7741), "https://www.google.com/maps/dir/?api=1&destination=-13.9626%2C33.7741");
});
test("badge tells supervisors what kind of location an order has", () => {
  const c = (source: string, lat: number | null, confirmed = true) => locationBadge({ latitude: lat, longitude: lat == null ? null : 33.7, source: source as never, confirmed });
  assert.equal(c("gps", -13.9), "gps"); assert.equal(c("pin", -13.9), "pin"); assert.equal(c("link", -13.9), "link");
  assert.equal(c("written", null), "written"); assert.equal(c("gps", -13.9, false), "incomplete");
  assert.equal(locationBadge(null), "incomplete");
});

const form = (o: Record<string, string>) => (k: string) => o[k] ?? "";
test("checkout location rules: confirmed, in range, inside Lilongwe, or written fallback", () => {
  const good = { locConfirmed: "1", locSource: "gps", locLat: "-13.96", locLng: "33.77", locAccuracy: "12.4" };
  const r = parseLocationFields(form(good), false); assert.ok(r.ok && r.location.latitude === -13.96 && r.location.accuracy_m === 12);
  assert.ok(!parseLocationFields(form({ ...good, locConfirmed: "" }), true).ok, "not confirmed");
  assert.ok(!parseLocationFields(form({ ...good, locLat: "abc" }), true).ok, "bad number");
  assert.ok(!parseLocationFields(form({ ...good, locLat: "95" }), true).ok, "out of range");
  assert.ok(!parseLocationFields(form({ ...good, locLat: "51.5", locLng: "-0.12" }), true).ok, "London");
  assert.ok(!parseLocationFields(form({ ...good, locLat: "-15.78", locLng: "35.0" }), true).ok, "Blantyre is outside Lilongwe");
  assert.ok(!parseLocationFields(form({ ...good, locSource: "teleport" }), true).ok, "unknown source");
  assert.ok(!parseLocationFields(form({ locConfirmed: "1", locSource: "link", locLat: "-13.96", locLng: "33.77", locUrl: "https://evil.example/x" }), true).ok, "bad link");
  assert.ok(parseLocationFields(form({ locConfirmed: "1", locSource: "link", locLat: "-13.96", locLng: "33.77", locUrl: "https://www.google.com/maps?q=-13.96,33.77" }), true).ok);
  assert.ok(!parseLocationFields(form({ locConfirmed: "1", locSource: "written" }), false).ok, "written needs a description");
  const w = parseLocationFields(form({ locConfirmed: "1", locSource: "written" }), true); assert.ok(w.ok && w.location.latitude === null);
  assert.ok(parseLocationFields(form(good), false, { ...LILONGWE_BOUNDS, south: -20 }).ok);
});

function pick(r: { lat: number; lng: number }) { return [r.lat, r.lng]; }

import { resolveMapsLink, reverseGeocode } from "./location-resolve.ts";
const redirect = (to: string) => new Response(null, { status: 302, headers: { location: to } });
test("short links are followed only through Google hosts, reading just the redirect address", async () => {
  const seen: string[] = [];
  const f = (async (u: string | URL) => { seen.push(String(u)); return redirect("https://www.google.com/maps/place/X/@-13.97,33.78,17z"); }) as typeof fetch;
  const r = await resolveMapsLink("https://maps.app.goo.gl/abc", f);
  assert.ok(r.ok && r.lat === -13.97 && r.lng === 33.78); assert.equal(seen.length, 1);
  const evil = (async () => redirect("https://evil.example/maps?q=-13.9,33.7")) as unknown as typeof fetch;
  assert.equal((await resolveMapsLink("https://maps.app.goo.gl/abc", evil)).ok, false);
  const consent = (async () => redirect("https://consent.google.com/m?continue=" + encodeURIComponent("https://www.google.com/maps?q=-13.95,33.77"))) as unknown as typeof fetch;
  const c = await resolveMapsLink("https://maps.app.goo.gl/abc", consent); assert.ok(c.ok && c.lat === -13.95);
  const loop = (async () => redirect("https://maps.app.goo.gl/again")) as unknown as typeof fetch;
  assert.equal((await resolveMapsLink("https://maps.app.goo.gl/abc", loop)).ok, false);
  const boom = (async () => { throw new Error("offline"); }) as unknown as typeof fetch;
  assert.equal((await resolveMapsLink("https://maps.app.goo.gl/abc", boom)).ok, false);
});
test("reverse geocoding is optional: any failure gives an empty result, and non-Malawi points are never sent", async () => {
  let calls = 0;
  const ok = (async () => { calls++; return Response.json({ display_name: "Long name", address: { road: "Kamuzu Procession Road", suburb: "Area 3", city: "Lilongwe" } }); }) as unknown as typeof fetch;
  assert.deepEqual(await reverseGeocode(-13.98, 33.78, ok), { address: "Kamuzu Procession Road, Area 3, Lilongwe", area: "Area 3" });
  assert.deepEqual(await reverseGeocode(51.5, -0.1, ok), { address: null, area: null }); assert.equal(calls, 1);
  const bad = (async () => new Response("nope", { status: 429 })) as unknown as typeof fetch;
  assert.deepEqual(await reverseGeocode(-13.98, 33.78, bad), { address: null, area: null });
  const boom = (async () => { throw new Error("x"); }) as unknown as typeof fetch;
  assert.deepEqual(await reverseGeocode(-13.98, 33.78, boom), { address: null, area: null });
});
