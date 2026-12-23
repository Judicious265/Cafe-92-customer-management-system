"use client";

import { useEffect, useId, useRef, useState } from "react";
import { ImagePlus, Loader2, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";

type Kind = "menu" | "banner";
// Pictures stored by this app. Other links are only previewed when they are https.
const OWN_STORAGE = `${process.env.NEXT_PUBLIC_SUPABASE_URL ?? "https://invalid.invalid"}/storage/v1/object/public/`;
const EDGE: Record<Kind, number> = { menu: 1200, banner: 1920 };
// How the picture is cropped on the public site. The preview uses the same shape, so what you see is what customers get.
const SHAPE: Record<Kind, string> = { menu: "aspect-[4/3] max-w-xs", banner: "aspect-[16/7] max-w-xl" };

/** Shrinks a photo in the browser first, so a 10 MB phone picture uploads in seconds on mobile data. */
async function shrink(file: File, edge: number): Promise<Blob> {
  const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  const scale = Math.min(1, edge / Math.max(bitmap.width, bitmap.height));
  const w = Math.max(1, Math.round(bitmap.width * scale));
  const h = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("no canvas");
  ctx.drawImage(bitmap, 0, 0, w, h);
  bitmap.close();
  const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/webp", 0.85));
  if (blob) return blob;
  const jpeg = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/jpeg", 0.85));
  if (!jpeg) throw new Error("encode failed");
  return jpeg;
}

type Focal = { x: number | null; y: number | null };
const clampPct = (n: number) => Math.min(100, Math.max(0, Math.round(n)));

export function ImageUploadField({
  name, label, kind, defaultValue, help, focal,
}: { name: string; label: string; kind: Kind; defaultValue?: string | null; help?: string; focal?: Focal }) {
  const id = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [url, setUrl] = useState(defaultValue ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const wrap = useRef<HTMLDivElement>(null);
  // Focal point: which part of a banner picture must stay in view when it is cropped (percent from left / top).
  const [fx, setFx] = useState<number | null>(focal?.x ?? null);
  const [fy, setFy] = useState<number | null>(focal?.y ?? null);
  const fxDefault = focal?.x ?? null;
  const fyDefault = focal?.y ?? null;

  // After the form is saved it clears itself; the chosen picture must clear with it.
  useEffect(() => {
    const form = wrap.current?.closest("form");
    const onReset = () => { setUrl(defaultValue ?? ""); setError(""); setFx(fxDefault); setFy(fyDefault); };
    form?.addEventListener("reset", onReset);
    return () => form?.removeEventListener("reset", onReset);
  }, [defaultValue, fxDefault, fyDefault]);

  async function onPick(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setError(""); setBusy(true);
    try {
      let blob: Blob;
      try { blob = await shrink(file, EDGE[kind]); }
      catch { throw new Error("This picture format is not supported. Use a JPEG, PNG or WebP picture."); }
      const body = new FormData();
      body.set("file", new File([blob], "upload", { type: blob.type }));
      body.set("kind", kind);
      const res = await fetch("/staff/upload", { method: "POST", body });
      const data = (await res.json().catch(() => ({}))) as { url?: string; error?: string };
      if (!res.ok || !data.url) throw new Error(data.error ?? "The upload failed. Please try again.");
      setUrl(data.url);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The upload failed. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  const canPreview = /^(https:\/\/|blob:)/.test(url) || url.startsWith(OWN_STORAGE);

  return (
    <div ref={wrap} className="flex flex-col gap-2 sm:col-span-2" data-image-field={name}>
      <span id={`${id}-l`} className="text-sm font-medium">{label}</span>
      <input type="hidden" name={name} value={url} />
      {focal && <><input type="hidden" name="focal_x" value={fx ?? ""} /><input type="hidden" name="focal_y" value={fy ?? ""} /></>}
      <div className={`relative w-full overflow-hidden rounded-xl border border-dashed border-border bg-muted ${SHAPE[kind]}`}>
        {canPreview ? (
          // eslint-disable-next-line @next/next/no-img-element -- admin preview of a just-uploaded or pasted picture
          <img src={url} alt="Preview of the chosen picture" className="h-full w-full object-cover" />
        ) : (
          <div className="flex h-full flex-col items-center justify-center gap-1 p-4 text-center text-sm text-muted-foreground">
            <ImagePlus aria-hidden className="h-8 w-8" />
            No picture chosen
          </div>
        )}
        {busy && (
          <div role="status" className="absolute inset-0 flex items-center justify-center gap-2 bg-background/80 text-sm font-medium">
            <Loader2 aria-hidden className="h-5 w-5 animate-spin" /> Uploading…
          </div>
        )}
      </div>
      {focal && canPreview && (
        <fieldset className="flex flex-col gap-3 rounded-xl border border-border bg-surface p-3" data-focal>
          <legend className="px-1 text-sm font-medium">Keep the important part in view</legend>
          <p className="text-xs text-muted-foreground">
            Banners are cropped to fit phones, tablets and wide screens. Tap the picture on the part that must always be visible, such as the Cafe 92 sign.
          </p>
          <div className="relative mx-auto w-fit max-w-full">
            {/* eslint-disable-next-line @next/next/no-img-element -- admin-only picker over the uncropped picture */}
            <img
              src={url} alt="Full picture. Tap to choose the part that must stay visible." draggable={false}
              className="max-h-64 max-w-full cursor-crosshair select-none rounded-lg"
              onClick={(e) => {
                const r = e.currentTarget.getBoundingClientRect();
                setFx(clampPct(((e.clientX - r.left) / r.width) * 100));
                setFy(clampPct(((e.clientY - r.top) / r.height) * 100));
              }}
            />
            <span
              aria-hidden
              className="pointer-events-none absolute h-6 w-6 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-accent/70 shadow-[0_0_0_2px_rgb(0_0_0/0.5)]"
              style={{ left: `${fx ?? 50}%`, top: `${fy ?? 40}%`, opacity: fx === null ? 0.45 : 1 }}
            />
          </div>
          <div className="grid gap-2 sm:grid-cols-2">
            <label className="flex flex-col gap-1 text-xs">Left to right: {fx ?? "auto"}
              <input type="range" min={0} max={100} value={fx ?? 50} onChange={(e) => { setFx(Number(e.target.value)); if (fy === null) setFy(40); }} />
            </label>
            <label className="flex flex-col gap-1 text-xs">Top to bottom: {fy ?? "auto"}
              <input type="range" min={0} max={100} value={fy ?? 40} onChange={(e) => { setFy(Number(e.target.value)); if (fx === null) setFx(50); }} />
            </label>
          </div>
          <div className="grid items-start gap-3 sm:grid-cols-[2fr_1fr]">
            {[["Wide screen", "aspect-[16/7]"], ["Phone", "aspect-[4/3]"]].map(([cap, shape]) => (
              <figure key={cap} className="flex flex-col gap-1">
                {/* eslint-disable-next-line @next/next/no-img-element -- live crop preview */}
                <img src={url} alt="" className={`w-full rounded-lg object-cover ${shape}`} style={{ objectPosition: `${fx ?? 50}% ${fy ?? 40}%` }} />
                <figcaption className="text-xs text-muted-foreground">{cap} preview</figcaption>
              </figure>
            ))}
          </div>
          <Button type="button" variant="outline" size="sm" className="self-start" onClick={() => { setFx(null); setFy(null); }} disabled={fx === null && fy === null}>
            Use automatic focus
          </Button>
        </fieldset>
      )}
      <div className="flex flex-wrap gap-2">
        <input ref={inputRef} id={`${id}-f`} type="file" accept="image/jpeg,image/png,image/webp,image/*" className="sr-only" aria-labelledby={`${id}-l`} onChange={onPick} disabled={busy} />
        <Button type="button" variant="outline" onClick={() => inputRef.current?.click()} disabled={busy}>
          <ImagePlus aria-hidden className="mr-2 h-4 w-4" />
          {url ? "Change picture" : "Choose picture"}
        </Button>
        {url && (
          <Button type="button" variant="outline" onClick={() => setUrl("")} disabled={busy}>
            <Trash2 aria-hidden className="mr-2 h-4 w-4" /> Remove
          </Button>
        )}
      </div>
      <p className="text-xs text-muted-foreground">
        {help ?? (kind === "banner"
          ? "A wide, landscape picture works best. It is cropped to fit phones and large screens, so keep the main subject in the middle."
          : "Pick a photo from your phone gallery or computer. It is cropped to a 4:3 box, so keep the dish in the middle.")}
      </p>
      <details className="text-sm">
        <summary className="cursor-pointer text-muted-foreground">Or use a picture link instead</summary>
        <input
          type="url" inputMode="url" aria-label={`${label}, link`} value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://"
          className="mt-2 h-10 w-full rounded-lg border border-border bg-surface px-3" maxLength={500}
        />
      </details>
      {error && <p role="alert" className="rounded-lg bg-danger/10 px-3 py-2 text-sm text-danger">{error}</p>}
    </div>
  );
}
