"use server";

import { allow, clientIp } from "@/lib/auth/rate-limit";
import { getCurrentCustomer } from "@/lib/auth/session";
import { inBounds, MALAWI_BOUNDS, validCoords } from "./location";
import { resolveMapsLink, reverseGeocode } from "./location-resolve";

export type LinkState = { ok: true; lat: number; lng: number; url: string } | { ok: false; error: string };
export type PlaceState = { address: string | null; area: string | null };

/** Turns a pasted Google Maps link (including short links) into coordinates. Signed-in customers only, and rate limited. */
export async function resolveMapsLinkAction(raw: string): Promise<LinkState> {
  const me = await getCurrentCustomer();
  if (!me) return { ok: false, error: "Your session has ended. Please sign in again." };
  const ip = await clientIp();
  const [a, b] = await Promise.all([allow(`maplink:c:${me.id}`, 20, 600), allow(`maplink:ip:${ip}`, 60, 600)]);
  if (!a || !b) return { ok: false, error: "Too many tries. Please wait a few minutes." };
  const r = await resolveMapsLink(String(raw ?? ""));
  if (r.ok) return { ok: true, lat: r.lat, lng: r.lng, url: r.url };
  return { ok: false, error: r.reason === "no_coordinates"
    ? "We could not find a location in that link. Please place the pin on the map instead."
    : "That does not look like a Google Maps location link. Open Google Maps, tap Share, and paste the link here." };
}

/** Optional street / area name for a pin. Failure is fine: the pin alone is enough for the rider. */
export async function reverseGeocodeAction(lat: number, lng: number): Promise<PlaceState> {
  const me = await getCurrentCustomer();
  if (!me || !validCoords(lat, lng) || !inBounds(lat, lng, MALAWI_BOUNDS)) return { address: null, area: null };
  const ok = await allow(`revgeo:c:${me.id}`, 30, 600);
  if (!ok) return { address: null, area: null };
  return reverseGeocode(lat, lng);
}
