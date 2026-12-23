"use client";

import Link from "next/link";
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { MediaImage } from "@/components/ui/media-image";
import type { Banner } from "@/lib/data/types";

const INTERVAL_MS = 6000;
// Used when a banner has no focal point yet: slightly above centre, where signs and subjects usually sit.
const DEFAULT_FOCUS = { x: 50, y: 40 };
const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

function subscribeReducedMotion(onChange: () => void) {
  const mq = window.matchMedia(REDUCED_MOTION_QUERY);
  mq.addEventListener("change", onChange);
  return () => mq.removeEventListener("change", onChange);
}

export function HeroSlider({ banners }: { banners: Banner[] }) {
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  // Autoplay is off for people who prefer reduced motion (server snapshot: false, then syncs on the client).
  const reducedMotion = useSyncExternalStore(
    subscribeReducedMotion,
    () => window.matchMedia(REDUCED_MOTION_QUERY).matches,
    () => false,
  );
  const count = banners.length;

  const go = useCallback((n: number) => setIndex(((n % count) + count) % count), [count]);

  useEffect(() => {
    if (count < 2 || paused || reducedMotion) return;
    const t = setInterval(() => setIndex((i) => (i + 1) % count), INTERVAL_MS);
    return () => clearInterval(t);
  }, [count, paused, reducedMotion]);

  if (count === 0) return null;

  return (
    <section
      aria-roledescription="carousel"
      aria-label="Featured promotions"
      className="relative isolate overflow-hidden bg-muted"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
    >
      {/* Height follows the screen width so photos are not squeezed into a thin strip: roughly 4:3 on phones,
          3:2 on tablets, and a tall cinematic frame on desktop, never taller than the visible window. */}
      <div className="relative h-[clamp(320px,88vw,480px)] max-h-[82svh] w-full md:h-[clamp(420px,58vw,600px)] lg:h-[clamp(500px,44vw,700px)]">
        {banners.map((b, i) => (
          <div
            key={b.id}
            role="group"
            aria-roledescription="slide"
            aria-label={`${i + 1} of ${count}`}
            aria-hidden={i !== index}
            className={`absolute inset-0 transition-opacity duration-700 ${i === index ? "opacity-100" : "pointer-events-none opacity-0"}`}
          >
            <MediaImage
              src={b.image_url}
              alt={b.title ?? ""}
              fill
              sizes="100vw"
              quality={80}
              priority={i === 0}
              className="object-cover"
              style={{ objectPosition: `${b.focal_x ?? DEFAULT_FOCUS.x}% ${b.focal_y ?? DEFAULT_FOCUS.y}%` }}
            />
            {/* Readability: a dark base under the text, a soft side shade on wide screens, and a faint top fade into the header. */}
            <div aria-hidden className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/85 via-black/35 via-45% to-transparent" />
            <div aria-hidden className="pointer-events-none absolute inset-0 hidden bg-gradient-to-r from-black/55 via-black/15 via-50% to-transparent md:block" />
            <div aria-hidden className="pointer-events-none absolute inset-x-0 top-0 h-20 bg-gradient-to-b from-black/35 to-transparent" />
            <div className="absolute inset-x-0 bottom-0 mx-auto max-w-6xl px-4 pb-14 sm:px-6 sm:pb-16">
              {b.title && (
                <h2 className="max-w-2xl text-balance text-3xl font-semibold leading-tight text-white [text-shadow:0_2px_12px_rgb(0_0_0/0.55)] sm:text-5xl">{b.title}</h2>
              )}
              {b.description && <p className="mt-3 max-w-xl text-base text-white/90 [text-shadow:0_1px_8px_rgb(0_0_0/0.6)] sm:text-lg">{b.description}</p>}
              {b.cta_label && b.cta_url && (
                <Link
                  href={b.cta_url}
                  tabIndex={i === index ? 0 : -1}
                  className="mt-5 inline-flex h-12 items-center rounded-lg bg-accent px-6 font-medium text-white shadow-lg hover:opacity-90 sm:mt-6 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
                >
                  {b.cta_label}
                </Link>
              )}
            </div>
          </div>
        ))}
      </div>

      {count > 1 && (
        <>
          <button
            type="button"
            aria-label="Previous slide"
            onClick={() => go(index - 1)}
            className="absolute left-3 top-1/2 hidden h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full bg-black/40 text-white hover:bg-black/60 sm:flex"
          >
            <ChevronLeft aria-hidden className="h-6 w-6" />
          </button>
          <button
            type="button"
            aria-label="Next slide"
            onClick={() => go(index + 1)}
            className="absolute right-3 top-1/2 hidden h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full bg-black/40 text-white hover:bg-black/60 sm:flex"
          >
            <ChevronRight aria-hidden className="h-6 w-6" />
          </button>
          <div className="absolute inset-x-0 bottom-5 flex justify-center gap-2">
            {banners.map((b, i) => (
              <button
                key={b.id}
                type="button"
                aria-label={`Go to slide ${i + 1}`}
                aria-current={i === index}
                onClick={() => go(i)}
                className={`h-2.5 rounded-full transition-all ${i === index ? "w-8 bg-white" : "w-2.5 bg-white/60"}`}
              />
            ))}
          </div>
        </>
      )}
    </section>
  );
}
