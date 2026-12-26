"use client";

// The interactive map (Leaflet + OpenStreetMap tiles). Loaded only when a customer, rider or supervisor opens a map,
// so the checkout stays light on slow mobile connections. No API key is needed; set NEXT_PUBLIC_MAP_TILE_URL to use
// another tile provider later.
import "leaflet/dist/leaflet.css";
import type { Map as LMap, Marker } from "leaflet";
import { useEffect, useRef } from "react";
import { LILONGWE_CENTER } from "@/lib/orders/location";

export type LatLng = { lat: number; lng: number };
type Props = {
  pin: LatLng | null;
  /** true: tap or drag to place the pin. false: view only (rider / supervisor). */
  editable?: boolean;
  onPick?: (p: LatLng) => void;
  /** The rider's own position, shown only after the rider chooses to share it. */
  rider?: LatLng | null;
  label: string;
  className?: string;
  /** Set by the picker to move the pin to the map centre ("Put the pin here"). */
  centreRequest?: number;
};

const TILES = process.env.NEXT_PUBLIC_MAP_TILE_URL || "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
const pinSvg = (fill: string) => `<svg xmlns="http://www.w3.org/2000/svg" width="34" height="46" viewBox="0 0 34 46"><path d="M17 45C17 45 2 27 2 16a15 15 0 0 1 30 0c0 11-15 29-15 29z" fill="${fill}" stroke="#fff" stroke-width="3"/><circle cx="17" cy="16" r="6" fill="#fff"/></svg>`;

export default function DeliveryMap({ pin, editable = false, onPick, rider, label, className, centreRequest = 0 }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const mapRef = useRef<LMap | null>(null);
  const pinRef = useRef<Marker | null>(null);
  const riderRef = useRef<Marker | null>(null);
  const leaflet = useRef<typeof import("leaflet") | null>(null);
  const pick = useRef(onPick); pick.current = onPick;
  const lastCentre = useRef(centreRequest);

  useEffect(() => {
    let dead = false;
    (async () => {
      const L = (await import("leaflet")).default;
      if (dead || !box.current || mapRef.current) return;
      leaflet.current = L;
      const start = pin ?? LILONGWE_CENTER;
      const map = L.map(box.current, { center: [start.lat, start.lng], zoom: pin ? 17 : 12, zoomControl: true, attributionControl: true, scrollWheelZoom: true });
      L.tileLayer(TILES, { maxZoom: 19, attribution: "© OpenStreetMap contributors" }).addTo(map);
      mapRef.current = map;
      if (editable) map.on("click", (e) => pick.current?.({ lat: e.latlng.lat, lng: e.latlng.lng }));
      setTimeout(() => map.invalidateSize(), 50);
      sync();
    })();
    return () => { dead = true; mapRef.current?.remove(); mapRef.current = null; pinRef.current = null; riderRef.current = null; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function sync() {
    const L = leaflet.current, map = mapRef.current; if (!L || !map) return;
    const icon = (c: string, w: number, h: number) => L.divIcon({ html: pinSvg(c), className: "", iconSize: [w, h], iconAnchor: [w / 2, h] });
    if (pin) {
      if (!pinRef.current) {
        const m = L.marker([pin.lat, pin.lng], { icon: icon("#8e1b2c", 34, 46), draggable: editable, keyboard: editable, title: label, alt: label }).addTo(map);
        if (editable) m.on("dragend", () => { const p = m.getLatLng(); pick.current?.({ lat: p.lat, lng: p.lng }); });
        pinRef.current = m;
        map.setView([pin.lat, pin.lng], Math.max(map.getZoom(), 17));
      } else {
        const cur = pinRef.current.getLatLng();
        if (Math.abs(cur.lat - pin.lat) > 1e-7 || Math.abs(cur.lng - pin.lng) > 1e-7) { pinRef.current.setLatLng([pin.lat, pin.lng]); map.panTo([pin.lat, pin.lng]); }
      }
    } else if (pinRef.current) { pinRef.current.remove(); pinRef.current = null; }
    if (rider) {
      if (!riderRef.current) riderRef.current = L.marker([rider.lat, rider.lng], { icon: icon("#2f5fa8", 26, 36), title: "You", alt: "Your position" }).addTo(map);
      else riderRef.current.setLatLng([rider.lat, rider.lng]);
      if (pin) map.fitBounds(L.latLngBounds([pin.lat, pin.lng], [rider.lat, rider.lng]), { padding: [40, 40], maxZoom: 17 });
    } else if (riderRef.current) { riderRef.current.remove(); riderRef.current = null; }
  }

  useEffect(sync, [pin?.lat, pin?.lng, rider?.lat, rider?.lng, editable]);   // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (centreRequest !== lastCentre.current) {
      lastCentre.current = centreRequest;
      const c = mapRef.current?.getCenter(); if (c) pick.current?.({ lat: c.lat, lng: c.lng });
    }
  }, [centreRequest]);

  return <div ref={box} role="application" aria-label={label} data-delivery-map className={className ?? "h-64 w-full overflow-hidden rounded-lg border border-border bg-muted"} />;
}
