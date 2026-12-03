import { z } from "zod";

const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/);

export type ThemeSettings = {
  primary?: string | null;
  primaryForeground?: string | null;
  accent?: string | null;
  accent2?: string | null;
  accent3?: string | null;
};

const VAR_MAP: Record<keyof ThemeSettings, string> = {
  primary: "--brand-primary",
  primaryForeground: "--brand-primary-foreground",
  accent: "--brand-accent",
  accent2: "--brand-accent-2",
  accent3: "--brand-accent-3",
};

/**
 * Turn the admin-configured theme (restaurant_settings.theme) into CSS variable overrides.
 * Each colour is validated on its own as #rrggbb, so one bad value is ignored without
 * discarding the others, and nothing but a validated hex can reach the style tag.
 * Null/missing values fall back to the defaults in globals.css.
 */
export function themeToCss(raw: unknown): string {
  if (typeof raw !== "object" || raw === null) return "";
  const record = raw as Record<string, unknown>;
  const decls = (Object.keys(VAR_MAP) as (keyof ThemeSettings)[])
    .map((key) => {
      const parsed = hex.safeParse(record[key]);
      return parsed.success ? `${VAR_MAP[key]}:${parsed.data};` : "";
    })
    .join("");
  return decls ? `:root{${decls}}` : "";
}
