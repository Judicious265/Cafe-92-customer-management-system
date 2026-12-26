// Delivery location helpers. Pure (no I/O) so they are unit-tested; used by the browser and the server.
// A pasted link is never opened or trusted by the browser: only coordinates are read out of its text, and only for Google Maps hosts.

export type Bounds = { south: number; north: number; west: number; east: number };
/** Rough box around Lilongwe and its suburbs. The real delivery coverage is still decided by the delivery areas the restaurant offers. */
export const LILONGWE_BOUNDS: Bounds = { south: -14.25, north: -13.75, west: 33.6, east: 34.0 };
export const MALAWI_BOUNDS: Bounds = { south: -17.2, north: -9.3, west: 32.6, east: 36.0 };
export const LILONGWE_CENTER = { lat: -13.9626, lng: 33.7741 };

export const LOCATION_SOURCES = ["gps", "pin", "link", "written"] as const;
export type LocationSource = (typeof LOCATION_SOURCES)[number];
export const SOURCE_LABEL: Record<LocationSource, string> = {
  gps: "Shared from GPS", pin: "Pin placed on the map", link: "From a Google Maps link", written: "Written directions only",
};

export const round6 = (n: number) => Math.round(n * 1e6) / 1e6;
export const inBounds = (lat: number, lng: number, b: Bounds) => lat >= b.south && lat <= b.north && lng >= b.west && lng <= b.east;
export const validCoords = (lat: unknown, lng: unknown): lat is number =>
  typeof lat === "number" && typeof lng === "number" && Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;

const num = "(-?\\d{1,3}(?:\\.\\d+)?)";
const PAIR = new RegExp(`^\\s*${num}\\s*[,;\\s]\\s*${num}\\s*$`);

function pair(a: string, b: string): { lat: number; lng: number } | null {
  const lat = Number(a), lng = Number(b);
  return validCoords(lat, lng) ? { lat: round6(lat), lng: round6(lng) } : null;
}

const GOOGLE_HOST = /^(?:www\.|maps\.)?google\.(?:com|co\.[a-z]{2}|[a-z]{2,3})$/i;
const SHORT_HOSTS = new Set(["maps.app.goo.gl", "goo.gl"]);
export const isGoogleMapsHost = (host: string) => GOOGLE_HOST.test(host);
export const isShortMapsHost = (host: string) => SHORT_HOSTS.has(host.toLowerCase());

export type LinkResult =
  | { ok: true; lat: number; lng: number; url: string }
  | { ok: false; reason: "short" | "invalid" | "no_coordinates"; url?: string };

/** Reads coordinates out of the text of a Google Maps link (or plain "lat, lng"). Does not fetch anything. */
export function parseMapsLink(input: string): LinkResult {
  const raw = input.trim();
  if (!raw || raw.length > 1000) return { ok: false, reason: "invalid" };
  const plain = PAIR.exec(raw);
  if (plain) { const c = pair(plain[1], plain[2]); return c ? { ok: true, ...c, url: "" } : { ok: false, reason: "invalid" }; }

  let u: URL;
  try { u = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`); } catch { return { ok: false, reason: "invalid" }; }
  if (u.protocol !== "https:" && u.protocol !== "http:") return { ok: false, reason: "invalid" };
  if (u.username || u.password) return { ok: false, reason: "invalid" };
  const host = u.hostname.toLowerCase();
  if (isShortMapsHost(host)) return { ok: false, reason: "short", url: `https://${host}${u.pathname}${u.search}` };
  if (!isGoogleMapsHost(host)) return { ok: false, reason: "invalid" };
  if (!u.pathname.startsWith("/maps") && host !== "maps.google.com") return { ok: false, reason: "invalid" };

  const clean = `https://${host}${u.pathname}${u.search}`.slice(0, 500);
  const path = decodeURIComponent(u.pathname + u.hash);
  // 1. the exact place marker (!3d<lat>!4d<lng>) beats the viewport centre
  const d = /!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/.exec(path + u.search);
  if (d) { const c = pair(d[1], d[2]); if (c) return { ok: true, ...c, url: clean }; }
  // 2. an explicit query: ?q=lat,lng  ?ll=  ?query=  ?destination=  ?center=
  for (const k of ["q", "ll", "query", "destination", "daddr", "center", "sll"]) {
    const v = u.searchParams.get(k);
    const m = v ? PAIR.exec(v) : null;
    if (m) { const c = pair(m[1], m[2]); if (c) return { ok: true, ...c, url: clean }; }
  }
  // 3. the viewport centre: /@lat,lng,zoom
  const at = new RegExp(`@${num},${num}`).exec(path);
  if (at) { const c = pair(at[1], at[2]); if (c) return { ok: true, ...c, url: clean }; }
  return { ok: false, reason: "no_coordinates", url: clean };
}

/** Google Maps directions to the exact pin (the URL the riders open). */
export function navigationUrl(lat: number, lng: number): string {
  return `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(`${round6(lat)},${round6(lng)}`)}`;
}
/** A link that just shows the pin (for sharing / copying). */
export function pinUrl(lat: number, lng: number): string {
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${round6(lat)},${round6(lng)}`)}`;
}

export type DeliveryLocation = {
  latitude: number | null; longitude: number | null; source: LocationSource; confirmed: boolean;
  area: string | null; resolved_address: string | null; google_maps_url: string | null; accuracy_m: number | null;
};

export type LocationBadge = "gps" | "pin" | "link" | "written" | "incomplete";
export const BADGE_TEXT: Record<LocationBadge, string> = {
  gps: "Confirmed GPS location", pin: "Manually selected pin", link: "Pin from Google Maps link",
  written: "Written directions only", incomplete: "Incomplete delivery location",
};
/** What a supervisor sees at a glance. An order without a confirmed location row (e.g. an older order) is "incomplete". */
export function locationBadge(loc: Pick<DeliveryLocation, "latitude" | "longitude" | "source" | "confirmed"> | null | undefined): LocationBadge {
  if (!loc || !loc.confirmed) return "incomplete";
  if (loc.latitude != null && loc.longitude != null) return loc.source === "gps" ? "gps" : loc.source === "link" ? "link" : "pin";
  return loc.source === "written" ? "written" : "incomplete";
}

export type LocationParse =
  | { ok: true; location: (Omit<DeliveryLocation, "confirmed"> & { confirmed: true }) }
  | { ok: false; error: string };

/** Checks the location fields the checkout form posts. Rules: a delivery order always needs a confirmed location. */
export function parseLocationFields(get: (k: string) => string, hasWrittenAddress: boolean, serviceBounds: Bounds = LILONGWE_BOUNDS): LocationParse {
  const t = (k: string, max: number) => get(k).trim().slice(0, max);
  if (get("locConfirmed") !== "1") return { ok: false, error: "Please confirm your delivery location before placing the order." };
  const source = get("locSource") as LocationSource;
  if (!(LOCATION_SOURCES as readonly string[]).includes(source)) return { ok: false, error: "Please confirm your delivery location before placing the order." };
  const area = t("area", 100) || null;
  const resolved = t("locResolved", 300) || null;
  if (source === "written") {
    if (!hasWrittenAddress) return { ok: false, error: "Without a map pin, please describe where to deliver (house, area and landmark)." };
    return { ok: true, location: { latitude: null, longitude: null, source, confirmed: true, area, resolved_address: null, google_maps_url: null, accuracy_m: null } };
  }
  const lat = Number(get("locLat")), lng = Number(get("locLng"));
  if (get("locLat") === "" || get("locLng") === "" || !validCoords(lat, lng)) return { ok: false, error: "That location is not valid. Please choose it again." };
  if (!inBounds(lat, lng, MALAWI_BOUNDS)) return { ok: false, error: "That location is outside Malawi. Please choose your delivery point again." };
  if (!inBounds(lat, lng, serviceBounds)) return { ok: false, error: "That location is outside our Lilongwe delivery area. Please move the pin, or call us." };
  let url: string | null = null;
  if (source === "link") {
    const r = parseMapsLink(get("locUrl"));
    if (!r.ok && r.reason !== "no_coordinates") return { ok: false, error: "That Google Maps link is not valid. Please paste it again or place the pin on the map." };
    url = r.ok && r.url ? r.url : null;
  }
  const acc = Number(get("locAccuracy"));
  return { ok: true, location: { latitude: round6(lat), longitude: round6(lng), source, confirmed: true, area, resolved_address: resolved, google_maps_url: url,
    accuracy_m: Number.isFinite(acc) && acc > 0 && acc < 100000 ? Math.round(acc) : null } };
}
