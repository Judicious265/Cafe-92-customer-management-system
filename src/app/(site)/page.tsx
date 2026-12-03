import { Suspense } from "react";
import Image from "next/image";
import Link from "next/link";
import { Clock, MapPin, Phone, Quote, Star } from "lucide-react";
import { FeaturedFallback, FeaturedSection } from "@/components/site/featured-section";
import { HeroSlider } from "@/components/site/hero-slider";
import {
  getBanners,
  getPromotions,
  getSiteSettings,
  getTestimonials,
} from "@/lib/data/public";
import { formatMWK } from "@/lib/utils";

export default async function Home() {
  const [banners, promotions, testimonials, settings] = await Promise.all([
    getBanners(),
    getPromotions(),
    getTestimonials(),
    getSiteSettings(),
  ]);

  const { restaurantInfo, contactInfo, operatingHours } = settings;
  const hours = Object.entries(operatingHours);
  const hasVisitInfo = hours.length > 0 || restaurantInfo.address || contactInfo.phone;

  return (
    <main>
      {banners.length > 0 ? (
        <HeroSlider banners={banners} />
      ) : (
        <section className="flex flex-col items-center gap-5 bg-muted px-6 py-20 text-center">
          <Image src="/logo.jpg" alt="" width={112} height={112} className="rounded-full" priority />
          <h1 className="text-4xl font-semibold sm:text-5xl">{restaurantInfo.name ?? "Cafe 92"}</h1>
          <p className="max-w-xl text-lg text-muted-foreground">
            {restaurantInfo.tagline ?? "Food and drinks, at your table or delivered across Lilongwe."}
          </p>
        </section>
      )}

      <section className="mx-auto flex max-w-6xl flex-col gap-3 px-4 py-10 sm:flex-row sm:items-center sm:justify-between sm:px-6">
        <p className="text-lg font-medium">Hungry? Browse the full menu and order.</p>
        <Link
          href="/menu"
          className="inline-flex h-12 items-center justify-center rounded-lg bg-primary px-6 font-medium text-primary-foreground hover:opacity-90"
        >
          View the menu
        </Link>
      </section>

      <Suspense fallback={<FeaturedFallback />}>
        <FeaturedSection />
      </Suspense>

      {promotions.length > 0 && (
        <section aria-labelledby="offers" className="mx-auto max-w-6xl px-4 py-10 sm:px-6">
          <h2 id="offers" className="mb-6 text-3xl font-semibold">
            Special offers
          </h2>
          <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {promotions.map((p) => (
              <li key={p.id} className="rounded-lg border border-border bg-surface p-5">
                <p className="text-sm font-semibold uppercase tracking-wide text-accent">
                  {p.discount_percent
                    ? `${p.discount_percent}% off`
                    : p.discount_amount
                      ? `${formatMWK(p.discount_amount)} off`
                      : "Offer"}
                </p>
                <h3 className="mt-1 font-sans text-lg font-semibold">{p.name}</h3>
                {p.description && <p className="mt-2 text-sm text-muted-foreground">{p.description}</p>}
              </li>
            ))}
          </ul>
        </section>
      )}

      {testimonials.length > 0 && (
        <section aria-labelledby="reviews" className="bg-muted py-12">
          <div className="mx-auto max-w-6xl px-4 sm:px-6">
            <h2 id="reviews" className="mb-6 text-3xl font-semibold">
              What our guests say
            </h2>
            <ul className="grid gap-4 md:grid-cols-3">
              {testimonials.map((t) => (
                <li key={t.id} className="flex flex-col gap-3 rounded-lg bg-surface p-5">
                  <Quote aria-hidden className="h-5 w-5 text-accent" />
                  <p>{t.comment}</p>
                  <div className="mt-auto flex items-center justify-between text-sm">
                    <span className="font-medium">{t.testimonial_name}</span>
                    {t.rating && (
                      <span className="flex items-center gap-1 text-warning" aria-label={`${t.rating} out of 5`}>
                        <Star aria-hidden className="h-4 w-4 fill-current" />
                        {t.rating}
                      </span>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          </div>
        </section>
      )}

      <section id="visit" aria-labelledby="visit-heading" className="mx-auto max-w-6xl scroll-mt-20 px-4 py-12 sm:px-6">
        <h2 id="visit-heading" className="mb-6 text-3xl font-semibold">
          Visit us
        </h2>
        {hasVisitInfo ? (
          <div className="grid gap-6 md:grid-cols-3">
            {(restaurantInfo.address || restaurantInfo.city) && (
              <div className="flex gap-3">
                <MapPin aria-hidden className="mt-1 h-5 w-5 shrink-0 text-primary" />
                <div>
                  <h3 className="font-sans font-semibold">Location</h3>
                  <p className="text-muted-foreground">
                    {[restaurantInfo.address, restaurantInfo.city, restaurantInfo.country].filter(Boolean).join(", ")}
                  </p>
                </div>
              </div>
            )}
            {hours.length > 0 && (
              <div className="flex gap-3">
                <Clock aria-hidden className="mt-1 h-5 w-5 shrink-0 text-primary" />
                <div>
                  <h3 className="font-sans font-semibold">Opening hours</h3>
                  <dl className="text-muted-foreground">
                    {hours.map(([days, time]) => (
                      <div key={days} className="flex gap-2">
                        <dt className="min-w-24">{days}</dt>
                        <dd>{time}</dd>
                      </div>
                    ))}
                  </dl>
                </div>
              </div>
            )}
            {contactInfo.phone && (
              <div className="flex gap-3">
                <Phone aria-hidden className="mt-1 h-5 w-5 shrink-0 text-primary" />
                <div>
                  <h3 className="font-sans font-semibold">Contact</h3>
                  <a href={`tel:${contactInfo.phone.replace(/[^+\d]/g, "")}`} className="text-muted-foreground underline-offset-4 hover:underline">
                    {contactInfo.phone}
                  </a>
                </div>
              </div>
            )}
          </div>
        ) : (
          <p className="text-muted-foreground">Location and opening hours will appear here once added by the restaurant.</p>
        )}
      </section>
    </main>
  );
}
