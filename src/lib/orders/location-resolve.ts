// Server-side helpers that talk to other websites. Both are best-effort and tightly limited:
//  - a short Google Maps link is followed by hand (never to a host that is not Google), reading only the redirect addresses;
//  - reverse geocoding asks OpenStreetMap's Nominatim for a street/area name for coordinates the customer chose.
import { inBounds, isGoogleMapsHost, isShortMapsHost, MALAWI_BOUNDS, parseMapsLink, type LinkResult } from "./location.ts";

type Fetch = typeof fetch;
const UA = "Cafe92-Ordering/1.0 (restaurant delivery pin lookup)";

export async function resolveMapsLink(raw: string, doFetch: Fetch = fetch): Promise<LinkResult> {
  let current = parseMapsLink(raw);
  if (current.ok || current.reason !== "short") return current;
  let url = current.url!;
  for (let hop = 0; hop < 4; hop++) {
    let res: Response;
    try { res = await doFetch(url, { redirect: "manual", signal: AbortSignal.timeout(4000), headers: { "user-agent": UA } }); } catch { return { ok: false, reason: "no_coordinates" }; }
    const next = res.headers.get("location");
    if (res.status < 300 || res.status > 399 || !next) return { ok: false, reason: "no_coordinates" };
    let target: URL;
    try { target = new URL(next, url); } catch { return { ok: false, reason: "invalid" }; }
    if (target.protocol !== "https:") return { ok: false, reason: "invalid" };
    // Google may send people through its consent page, which carries the real address in ?continue=
    if (target.hostname === "consent.google.com") {
      const cont = target.searchParams.get("continue");
      if (!cont) return { ok: false, reason: "no_coordinates" };
      try { target = new URL(cont); } catch { return { ok: false, reason: "invalid" }; }
    }
    const host = target.hostname.toLowerCase();
    if (!isGoogleMapsHost(host) && !isShortMapsHost(host)) return { ok: false, reason: "invalid" };
    current = parseMapsLink(target.toString());
    if (current.ok) return current;
    if (current.reason !== "short" && current.reason !== "no_coordinates") return current;
    if (current.reason === "no_coordinates") { url = target.toString(); continue; }
    url = current.url!;
  }
  return { ok: false, reason: "no_coordinates" };
}

export type Place = { address: string | null; area: string | null };

export async function reverseGeocode(lat: number, lng: number, doFetch: Fetch = fetch): Promise<Place> {
  if (!inBounds(lat, lng, MALAWI_BOUNDS)) return { address: null, area: null };
  try {
    const u = new URL("https://nominatim.openstreetmap.org/reverse");
    u.search = new URLSearchParams({ format: "jsonv2", lat: String(lat), lon: String(lng), zoom: "18", addressdetails: "1" }).toString();
    const res = await doFetch(u, { signal: AbortSignal.timeout(3500), headers: { "user-agent": UA, "accept-language": "en" } });
    if (!res.ok) return { address: null, area: null };
    const j = (await res.json()) as { display_name?: unknown; address?: Record<string, unknown> };
    const a = j.address ?? {};
    const pick = (...k: string[]) => { for (const x of k) { const v = a[x]; if (typeof v === "string" && v.trim()) return v.trim().slice(0, 100); } return null; };
    const area = pick("suburb", "neighbourhood", "quarter", "city_district", "village", "town");
    const road = pick("road", "pedestrian", "residential");
    const parts = [road, area, pick("city", "town", "municipality")].filter(Boolean);
    const address = parts.length ? [...new Set(parts)].join(", ").slice(0, 300) : typeof j.display_name === "string" ? j.display_name.slice(0, 300) : null;
    return { address, area };
  } catch { return { address: null, area: null }; }
}
