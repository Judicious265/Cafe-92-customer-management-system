import Link from "next/link";
import { cacheLife } from "next/cache";
import { safeHref } from "@/lib/data/public";
import type { SiteSettings } from "@/lib/data/types";

const SOCIAL_LABELS: Record<string, string> = {
  facebook: "Facebook",
  instagram: "Instagram",
  tiktok: "TikTok",
  x: "X",
};

/** Cached so the current time is resolved once per day rather than at prerender time. */
async function Year() {
  "use cache";
  cacheLife("days");
  return new Date().getFullYear();
}

export function SiteFooter({ settings }: { settings: SiteSettings }) {
  const name = settings.restaurantInfo.name ?? "Cafe 92";
  const socials = Object.entries(settings.socialLinks)
    .filter(([key]) => key in SOCIAL_LABELS)
    .map(([key, value]) => ({ key, href: safeHref(value) }))
    .filter((s): s is { key: string; href: string } => s.href !== null);

  return (
    <footer className="mt-16 border-t border-border bg-muted">
      <div className="mx-auto grid max-w-6xl gap-8 px-4 py-10 text-sm sm:grid-cols-3 sm:px-6">
        <div>
          <p className="font-display text-xl font-semibold">{name}</p>
          <p className="mt-2 text-muted-foreground">{settings.alcoholNotice}</p>
        </div>
        <nav aria-label="Footer" className="flex flex-col gap-2">
          <Link href="/menu" className="font-medium underline-offset-4 hover:underline">Menu</Link>
          <Link href="/#visit" className="font-medium underline-offset-4 hover:underline">Visit us</Link>
          <Link href="/account" className="font-medium underline-offset-4 hover:underline">My account and orders</Link>
        </nav>
        <nav aria-label="Social media" className="flex flex-wrap content-start gap-4">
          {socials.map((s) => (
            <a
              key={s.key}
              href={s.href}
              target="_blank"
              rel="noopener noreferrer"
              className="font-medium underline-offset-4 hover:underline"
            >
              {SOCIAL_LABELS[s.key]}
            </a>
          ))}
        </nav>
      </div>
      <div className="border-t border-border">
        <p className="mx-auto max-w-6xl px-4 py-4 text-xs text-muted-foreground sm:px-6">
          © <Year /> {name}. All rights reserved.
        </p>
      </div>
    </footer>
  );
}
