"use client";

import dynamic from "next/dynamic";
import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { resolveMapsLinkAction, reverseGeocodeAction } from "@/lib/orders/location-actions";
import { inBounds, LILONGWE_BOUNDS, MALAWI_BOUNDS, parseMapsLink, round6, SOURCE_LABEL, type LocationSource } from "@/lib/orders/location";
import { cn } from "@/lib/utils";

const DeliveryMap = dynamic(() => import("./delivery-map"), { ssr: false, loading: () => <div className="h-64 w-full animate-pulse rounded-lg bg-muted" aria-busy="true" /> });

type Pt = { lat: number; lng: number };
export type LocationFields = { address: string; area: string; landmark: string; instructions: string };
type Props = { values: LocationFields; onChange: (v: LocationFields) => void; errors: Record<string, string | undefined> };

// Future: optional live location sharing would add a new LocationSource and a separate, time-limited consent step here.
// Nothing in this component watches the position (no watchPosition): the location is read once, when the customer asks.

export function DeliveryLocationPicker({ values, onChange, errors }: Props) {
  const [pin, setPin] = useState<Pt | null>(null);
  const [source, setSource] = useState<LocationSource | null>(null);
  const [accuracy, setAccuracy] = useState<number | null>(null);
  const [url, setUrl] = useState("");
  const [linkText, setLinkText] = useState("");
  const [resolved, setResolved] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [showMap, setShowMap] = useState(false);
  const [written, setWritten] = useState(false);
  const [busy, setBusy] = useState<"gps" | "link" | null>(null);
  const [msg, setMsg] = useState<{ kind: "ok" | "error" | "info"; text: string } | null>(null);
  const [centreReq, setCentreReq] = useState(0);
  const geoSeq = useRef(0);
  const set = (k: keyof LocationFields) => (e: React.ChangeEvent<HTMLInputElement>) => onChange({ ...values, [k]: e.target.value });

  const inArea = (p: Pt) => inBounds(p.lat, p.lng, LILONGWE_BOUNDS);

  /** A pin was chosen (any way). Resets confirmation, checks the area, and looks up a street name in the background. */
  function choose(p: Pt, src: LocationSource, acc: number | null = null, link = "") {
    const q = { lat: round6(p.lat), lng: round6(p.lng) };
    setPin(q); setSource(src); setAccuracy(acc); setUrl(link); setConfirmed(false); setWritten(false); setShowMap(true); setResolved("");
    if (!inBounds(q.lat, q.lng, MALAWI_BOUNDS)) setMsg({ kind: "error", text: "That point is outside Malawi. Please choose your delivery point again." });
    else if (!inArea(q)) setMsg({ kind: "error", text: "That point is outside our Lilongwe delivery area. Move the pin closer, or call us." });
    else if (acc && acc > 500) setMsg({ kind: "info", text: `Your phone could only find you to within about ${Math.round(acc)} m. Please drag the pin to your exact door or gate.` });
    else setMsg({ kind: "ok", text: src === "gps" ? "Location found. Check the pin, adjust it if needed, then confirm." : "Pin placed. Check it, adjust if needed, then confirm." });
    const seq = ++geoSeq.current;
    if (inBounds(q.lat, q.lng, LILONGWE_BOUNDS)) {
      setTimeout(async () => {
        if (seq !== geoSeq.current) return;
        const r = await reverseGeocodeAction(q.lat, q.lng).catch(() => ({ address: null, area: null }));
        if (seq !== geoSeq.current) return;
        if (r.address) setResolved(r.address);
        if (r.area && !values.area) onChange({ ...values, area: r.area });
      }, 700);
    }
  }

  function useGps() {
    setMsg(null);
    if (typeof navigator === "undefined" || !("geolocation" in navigator)) {
      setMsg({ kind: "error", text: "This device or browser cannot share its location. Place the pin on the map instead." }); return;
    }
    setBusy("gps");
    navigator.geolocation.getCurrentPosition(
      (pos) => { setBusy(null); choose({ lat: pos.coords.latitude, lng: pos.coords.longitude }, "gps", pos.coords.accuracy); },
      (err) => {
        setBusy(null);
        setMsg({ kind: "error", text:
          err.code === err.PERMISSION_DENIED ? "Location permission was denied. You can allow it in your browser settings, or place the pin on the map instead."
          : err.code === err.TIMEOUT ? "Finding your location took too long. Move to an open area and try again, or place the pin on the map."
          : "Your location is not available right now (is GPS switched on?). You can place the pin on the map instead." });
      },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 },
    );
  }

  async function findLink() {
    setMsg(null);
    const local = parseMapsLink(linkText);
    if (local.ok) { choose(local, "link", null, local.url); return; }
    if (local.reason !== "short") {
      setMsg({ kind: "error", text: local.reason === "no_coordinates" ? "We could not find a location in that link. Please place the pin on the map instead." : "That does not look like a Google Maps location link. Open Google Maps, tap Share, and paste the link here." });
      return;
    }
    setBusy("link");
    const r = await resolveMapsLinkAction(linkText).catch(() => null);
    setBusy(null);
    if (r?.ok) choose(r, "link", null, r.url); else setMsg({ kind: "error", text: r?.error ?? "We could not read that link. Check your connection, or place the pin on the map." });
  }

  const hasPin = pin !== null && inArea(pin);
  const canConfirm = written ? values.address.trim().length >= 5 : hasPin;
  // Editing the directions or moving the pin after confirming withdraws the confirmation.
  const isConfirmed = confirmed && canConfirm;

  return (
    <section aria-labelledby="loc-h" data-location-picker className="flex flex-col gap-4 rounded-lg border border-border bg-surface p-4">
      <div>
        <h3 id="loc-h" className="font-sans! text-lg font-semibold uppercase tracking-wide">Delivery location</h3>
        <p className="mt-1 text-sm text-muted-foreground">
          A map pin is the best way for the rider to find you. Your phone will ask permission only when you tap the button. We use your location only for this delivery and erase it after 30 days.
        </p>
      </div>

      {isConfirmed ? (
        <div data-location-confirmed className="rounded-lg border border-success/50 bg-success/10 p-3">
          <p className="font-semibold text-success">Delivery location confirmed</p>
          {hasPin && pin && <p className="text-sm">{SOURCE_LABEL[source ?? "pin"]} · {pin.lat.toFixed(6)}, {pin.lng.toFixed(6)}{resolved ? ` · ${resolved}` : ""}</p>}
          {written && <p className="text-sm">{SOURCE_LABEL.written}: {values.address}</p>}
          <Button type="button" variant="outline" size="sm" className="mt-2" onClick={() => setConfirmed(false)}>Change location</Button>
        </div>
      ) : (
        <>
          <div className="grid gap-2 sm:grid-cols-2">
            <Button type="button" onClick={useGps} disabled={busy === "gps"} data-use-gps>
              {busy === "gps" ? <><span aria-hidden className="h-4 w-4 animate-spin rounded-full border-2 border-white/40 border-t-white" /> Finding you…</> : "📍 Use my current location"}
            </Button>
            <Button type="button" variant="outline" onClick={() => { setShowMap(true); setWritten(false); setMsg({ kind: "info", text: "Tap the map to drop the pin, then drag it to your exact spot." }); }} data-select-on-map>
              🗺️ Select location on map
            </Button>
          </div>

          <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
            <div className="flex-1"><Input label="Or paste a Google Maps location link" value={linkText} onChange={(e) => setLinkText(e.target.value)} placeholder="https://maps.app.goo.gl/…" inputMode="url" autoComplete="off" name="locLinkText" /></div>
            <Button type="button" variant="outline" onClick={findLink} disabled={busy === "link" || !linkText.trim()} data-find-link>{busy === "link" ? "Reading link…" : "Find on map"}</Button>
          </div>

          {msg && <p role={msg.kind === "error" ? "alert" : "status"} data-location-msg={msg.kind} className={cn("rounded-lg px-3 py-2 text-sm", msg.kind === "error" ? "border border-danger/40 bg-danger/10 text-danger" : msg.kind === "ok" ? "border border-success/40 bg-success/10 text-success" : "bg-muted")}>{msg.text}</p>}

          {showMap && !written && (
            <div className="flex flex-col gap-2">
              <DeliveryMap pin={pin} editable onPick={(p) => choose(p, "pin")} label="Delivery location map. Tap to place the pin." centreRequest={centreReq} className="h-72 w-full overflow-hidden rounded-lg border border-border bg-muted sm:h-80" />
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Button type="button" variant="outline" size="sm" onClick={() => setCentreReq((n) => n + 1)}>Put the pin at the centre of the map</Button>
                {pin && <p className="text-sm text-muted-foreground" data-coords>{pin.lat.toFixed(6)}, {pin.lng.toFixed(6)}{accuracy ? ` (±${Math.round(accuracy)} m)` : ""}</p>}
              </div>
              {resolved && <p className="text-sm">Near: <strong>{resolved}</strong></p>}
            </div>
          )}

          {!written && !hasPin && (
            <button type="button" className="self-start text-sm underline" onClick={() => { setWritten(true); setShowMap(false); setPin(null); setSource("written"); setMsg(null); }} data-use-written>
              I can’t share a pin — use written directions only
            </button>
          )}
          {written && <p className="rounded-lg bg-muted px-3 py-2 text-sm">Without a pin the rider relies on your written directions, so please be as specific as you can below. <button type="button" className="underline" onClick={() => { setWritten(false); setSource(null); }}>Use a map pin instead</button></p>}
        </>
      )}

      <div className="grid gap-4 sm:grid-cols-2">
        <Input name="address" label={written ? "House or building, area and landmark (required)" : "House or building name or number"} value={values.address} onChange={set("address")} error={errors.address} autoComplete="street-address" placeholder="House 12" />
        <Input name="area" label="Area or neighbourhood" value={values.area} onChange={set("area")} error={errors.area} placeholder="Area 47" />
        <Input name="landmark" label="Nearby landmark (optional)" value={values.landmark} onChange={set("landmark")} error={errors.landmark} placeholder="Near the filling station" />
        <Input name="deliveryInstructions" label="Instructions for the rider (optional)" value={values.instructions} onChange={set("instructions")} error={errors.deliveryInstructions} placeholder="Blue gate opposite the school" />
      </div>

      {!isConfirmed && (
        <Button type="button" variant="accent" size="lg" disabled={!canConfirm} onClick={() => { setConfirmed(true); setMsg(null); }} data-confirm-location>
          Confirm delivery location
        </Button>
      )}
      {errors.location && <p role="alert" data-location-error className="text-sm text-danger">{errors.location}</p>}

      <input type="hidden" name="locConfirmed" value={isConfirmed ? "1" : ""} />
      <input type="hidden" name="locSource" value={isConfirmed ? (written ? "written" : (source ?? "")) : ""} />
      <input type="hidden" name="locLat" value={isConfirmed && !written && pin ? String(pin.lat) : ""} />
      <input type="hidden" name="locLng" value={isConfirmed && !written && pin ? String(pin.lng) : ""} />
      <input type="hidden" name="locAccuracy" value={accuracy ? String(Math.round(accuracy)) : ""} />
      <input type="hidden" name="locResolved" value={resolved} />
      <input type="hidden" name="locUrl" value={source === "link" ? url : ""} />
    </section>
  );
}
