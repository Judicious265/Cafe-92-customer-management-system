"use client";

import dynamic from "next/dynamic";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { BADGE_TEXT, locationBadge, navigationUrl, pinUrl, SOURCE_LABEL, type DeliveryLocation, type LocationBadge } from "@/lib/orders/location";
import { cn } from "@/lib/utils";

const DeliveryMap = dynamic(() => import("./delivery-map"), { ssr: false, loading: () => <div className="h-56 w-full animate-pulse rounded-lg bg-muted" aria-busy="true" /> });

const TONE: Record<LocationBadge, string> = {
  gps: "bg-success/15 text-success", pin: "bg-success/15 text-success", link: "bg-success/15 text-success",
  written: "bg-warning/15 text-warning", incomplete: "bg-danger/10 text-danger",
};
export function LocationBadgeTag({ location }: { location: DeliveryLocation | null | undefined }) {
  const b = locationBadge(location);
  return <span data-location-badge={b} className={cn("inline-block rounded-full px-2.5 py-0.5 text-xs font-semibold", TONE[b])}>{BADGE_TEXT[b]}</span>;
}

type Props = { location: DeliveryLocation | null; area?: string | null; rider?: boolean; orderNumber: string };

/** Pin details for staff: coordinates, a Navigate button (Google Maps directions to the exact pin), copy link, and a map shown on request. */
export function DeliveryPin({ location, area, rider = false, orderNumber }: Props) {
  const [map, setMap] = useState(false);
  const [mine, setMine] = useState<{ lat: number; lng: number } | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const lat = location?.latitude ?? null, lng = location?.longitude ?? null;
  const has = lat !== null && lng !== null && location?.confirmed;

  return (
    <div className="mt-2 flex flex-col gap-2" data-delivery-pin={orderNumber}>
      <p className="flex flex-wrap items-center gap-2 text-sm"><LocationBadgeTag location={location} />{location && <span className="text-muted-foreground">{SOURCE_LABEL[location.source]}</span>}</p>
      {(area || location?.area) && <p className="text-sm"><strong>Area:</strong> {location?.area ?? area}</p>}
      {has ? (
        <>
          <p className="text-sm" data-pin-coords><strong>Pin:</strong> {lat.toFixed(6)}, {lng.toFixed(6)}{location?.accuracy_m ? ` (±${location.accuracy_m} m)` : ""}{location?.resolved_address ? ` · ${location.resolved_address}` : ""}</p>
          <a href={navigationUrl(lat, lng)} target="_blank" rel="noopener noreferrer" data-navigate
             className={cn("inline-flex items-center justify-center rounded-lg bg-accent px-5 text-center font-bold uppercase tracking-wide text-white hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring", rider ? "h-14 text-lg" : "h-11 text-base")}>
            Navigate to customer
          </a>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => setMap((m) => !m)} aria-expanded={map}>{map ? "Hide map" : "Show map"}</Button>
            <Button type="button" variant="outline" size="sm" onClick={async () => { try { await navigator.clipboard.writeText(pinUrl(lat, lng)); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch { setNote("Could not copy. Long-press the Navigate button to copy its link."); } }}>
              {copied ? "Link copied" : "Copy map link"}
            </Button>
            {rider && (
              <Button type="button" variant="outline" size="sm" data-show-my-position onClick={() => {
                setNote("Your phone will ask to share your position. It is used only to show you on this map and is not sent to Cafe 92.");
                navigator.geolocation?.getCurrentPosition(
                  (p) => { setMine({ lat: p.coords.latitude, lng: p.coords.longitude }); setMap(true); setNote(null); },
                  () => setNote("Could not get your position. Navigation still works from Google Maps."),
                  { enableHighAccuracy: true, timeout: 12000, maximumAge: 30000 },
                );
              }}>Show my position</Button>
            )}
          </div>
          {note && <p role="status" className="text-xs text-muted-foreground">{note}</p>}
          {map && <DeliveryMap pin={{ lat, lng }} rider={mine} label={`Delivery pin for order ${orderNumber}`} className="h-56 w-full overflow-hidden rounded-lg border border-border bg-muted" />}
        </>
      ) : (
        <p className="text-sm text-muted-foreground" data-no-pin>
          {location?.source === "written" ? "The customer gave written directions only. Use the address, landmark and instructions below, and call them if you cannot find the place." : "There is no map pin for this order. Use the written directions and call the customer if needed."}
        </p>
      )}
    </div>
  );
}
