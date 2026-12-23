import { createClient } from "@supabase/supabase-js";
import { cacheLife, cacheTag } from "next/cache";
import { connection } from "next/server";
import type {
  Banner,
  Customisation,
  MenuCategory,
  MenuItem,
  Promotion,
  SiteSettings,
  Testimonial,
} from "./types";

/**
 * Read-only data for the public site. Uses the anon key only: what a visitor can see is
 * decided by RLS and the public views in migrations 002 and 004, never by this code.
 * If Supabase is not configured yet, every reader returns an empty result so pages
 * render their empty states instead of failing.
 */
function publicClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!url || !key) return null;
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

export function isBackendConfigured() {
  return Boolean(process.env.NEXT_PUBLIC_SUPABASE_URL && process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY);
}

/** Only allow same-site paths or http(s) links, so admin-entered URLs cannot carry javascript: payloads. */
export function safeHref(url: string | null | undefined): string | null {
  if (!url) return null;
  const v = url.trim();
  if (v.startsWith("/") && !v.startsWith("//")) return v;
  try {
    const u = new URL(v);
    return u.protocol === "https:" || u.protocol === "http:" ? u.toString() : null;
  } catch {
    return null;
  }
}

const DEFAULT_ALCOHOL_NOTICE = "Alcohol is not sold to persons under 18.";

export async function getSiteSettings(): Promise<SiteSettings> {
  "use cache";
  cacheLife("minutes");
  cacheTag("settings");

  const empty: SiteSettings = {
    theme: null,
    restaurantInfo: {},
    contactInfo: {},
    socialLinks: {},
    operatingHours: {},
    alcoholNotice: DEFAULT_ALCOHOL_NOTICE,
  };
  const db = publicClient();
  if (!db) return empty;

  const { data, error } = await db.from("restaurant_settings").select("key, value");
  if (error || !data) return empty;
  const byKey = Object.fromEntries(data.map((r) => [r.key, r.value]));
  return {
    theme: byKey.theme ?? null,
    restaurantInfo: byKey.restaurant_info ?? {},
    contactInfo: byKey.contact_info ?? {},
    socialLinks: byKey.social_links ?? {},
    operatingHours: byKey.operating_hours ?? {},
    alcoholNotice: typeof byKey.alcohol_notice === "string" ? byKey.alcohol_notice : DEFAULT_ALCOHOL_NOTICE,
  };
}

export async function getBanners(): Promise<Banner[]> {
  "use cache";
  cacheLife("minutes");
  cacheTag("banners");

  const db = publicClient();
  if (!db) return [];
  // RLS already restricts to active banners inside their schedule window.
  const base = "id, title, description, image_url, cta_label, cta_url, sort_order";
  let { data, error } = await db.from("promotional_banners").select(`${base}, focal_x, focal_y`).order("sort_order", { ascending: true });
  if (error) {
    // Migration 015 (focal point) has not been run yet: keep showing banners without it rather than none.
    const retry = await db.from("promotional_banners").select(base).order("sort_order", { ascending: true });
    data = retry.data?.map((b) => ({ ...b, focal_x: null, focal_y: null })) ?? null;
    error = retry.error;
  }
  if (error || !data) return [];
  return data.map((b) => ({ ...b, cta_url: safeHref(b.cta_url) }));
}

export async function getPromotions(): Promise<Promotion[]> {
  "use cache";
  cacheLife("minutes");
  cacheTag("promotions");

  const db = publicClient();
  if (!db) return [];
  const { data, error } = await db
    .from("promotions")
    .select("id, name, description, discount_percent, discount_amount");
  if (error || !data) return [];
  return data.map((p) => ({
    ...p,
    discount_percent: p.discount_percent === null ? null : Number(p.discount_percent),
    discount_amount: p.discount_amount === null ? null : Number(p.discount_amount),
  }));
}

export async function getTestimonials(): Promise<Testimonial[]> {
  "use cache";
  cacheLife("hours");
  cacheTag("testimonials");

  const db = publicClient();
  if (!db) return [];
  const { data, error } = await db
    .from("public_testimonials")
    .select("id, rating, comment, testimonial_name")
    .order("created_at", { ascending: false })
    .limit(6);
  if (error || !data) return [];
  return data as Testimonial[];
}

/**
 * The menu is read fresh on every request (never cached) so availability changes reach
 * customers immediately. Callers render it behind <Suspense>; it streams in after the shell.
 */
export async function getMenu(): Promise<{ categories: MenuCategory[]; items: MenuItem[] }> {
  await connection();
  const db = publicClient();
  if (!db) return { categories: [], items: [] };

  const [cats, items, customs] = await Promise.all([
    db
      .from("menu_categories")
      .select("id, name, station, is_alcoholic, sort_order")
      .order("sort_order", { ascending: true }),
    db
      .from("menu_items_public")
      .select("id, category_id, name, description, price, image_url, is_available, is_special")
      .order("name", { ascending: true }),
    db
      .from("menu_item_customisations")
      .select("id, menu_item_id, group_name, option_name, price_delta, allow_multiple"),
  ]);
  if (cats.error || items.error) return { categories: [], items: [] };

  const customByItem = new Map<string, Customisation[]>();
  for (const c of customs.data ?? []) {
    const list = customByItem.get(c.menu_item_id) ?? [];
    list.push({ ...c, price_delta: Number(c.price_delta) });
    customByItem.set(c.menu_item_id, list);
  }

  return {
    categories: (cats.data ?? []) as MenuCategory[],
    items: (items.data ?? []).map((i) => ({
      ...i,
      price: Number(i.price),
      customisations: customByItem.get(i.id) ?? [],
    })) as MenuItem[],
  };
}
