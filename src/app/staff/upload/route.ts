import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import sharp from "sharp";
import { createAdminClient } from "@/lib/supabase/admin";
import { getStaff } from "@/lib/staff/session";

const BUCKET = "public-media";
const MAX_BYTES = 4 * 1024 * 1024; // Vercel rejects request bodies over 4.5 MB
const ALLOWED = new Set(["jpeg", "png", "webp"]);
// Longest edge kept per kind. Menu photos show small; banners fill the screen width.
const KINDS = { menu: { folder: "menu", edge: 1200 }, banner: { folder: "banners", edge: 1920 } } as const;
const NO_STORE = { "Cache-Control": "no-store" };

const fail = (error: string, status: number) => NextResponse.json({ error }, { status, headers: NO_STORE });

/**
 * Staff image upload for menu photos and homepage banners.
 * The role is read from the database (never from the request). The picture is decoded and re-encoded
 * on the server (WebP, orientation fixed, metadata such as GPS location removed, size capped), so only a
 * real JPEG, PNG or WebP can ever be stored, whatever the file claims to be.
 */
export async function POST(req: Request) {
  // Cookie-authenticated POST: refuse requests that did not come from this site's own pages.
  const origin = req.headers.get("origin");
  const host = req.headers.get("host");
  if (!origin || !host || new URL(origin).host !== host) return fail("This request was not accepted.", 403);

  const staff = await getStaff();
  if (!staff) return fail("Your session has ended. Please sign in again.", 401);
  // Menu photos: admin, supervisor, and kitchen / bartender (who send them for approval). Banners: admin only.
  const canMenu = ["admin", "supervisor", "kitchen", "bartender"].includes(staff.role);
  if (!canMenu) return fail("Your role cannot upload pictures.", 403);

  let form: FormData;
  try { form = await req.formData(); } catch { return fail("The upload could not be read. Please try again.", 400); }
  const file = form.get("file");
  const kind = String(form.get("kind") ?? "");
  if (!(kind in KINDS)) return fail("Unknown picture type.", 400);
  if (kind === "banner" && staff.role !== "admin") return fail("Your role cannot upload pictures.", 403);
  if (!(file instanceof File) || file.size === 0) return fail("Choose a picture first.", 400);
  if (file.size > MAX_BYTES) return fail("That picture is too large. Choose one under 4 MB.", 413);

  const { folder, edge } = KINDS[kind as keyof typeof KINDS];
  let output: Buffer;
  try {
    const input = Buffer.from(await file.arrayBuffer());
    const img = sharp(input, { limitInputPixels: 60_000_000, failOn: "error" });
    const meta = await img.metadata();
    if (!meta.format || !ALLOWED.has(meta.format)) return fail("Use a JPEG, PNG or WebP picture.", 415);
    output = await img.rotate().resize({ width: edge, height: edge, fit: "inside", withoutEnlargement: true }).webp({ quality: 82 }).toBuffer();
  } catch {
    return fail("That file is not a picture we can use. Try a JPEG, PNG or WebP.", 415);
  }

  const path = `${folder}/${randomUUID()}.webp`;
  const admin = createAdminClient();
  const { error } = await admin.storage.from(BUCKET).upload(path, output, { contentType: "image/webp", cacheControl: "31536000", upsert: false });
  if (error) {
    console.error("image upload failed:", error.message);
    return fail("The picture could not be saved. Please try again.", 500);
  }
  const { data } = admin.storage.from(BUCKET).getPublicUrl(path);
  return NextResponse.json({ url: data.publicUrl }, { headers: NO_STORE });
}
