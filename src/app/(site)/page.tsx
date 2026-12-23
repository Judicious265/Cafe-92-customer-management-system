import { Suspense } from "react";
import Image from "next/image";
import Link from "next/link";
import { ArrowRight, Bike, Clock, MapPin, Phone, QrCode, Quote, Star, UtensilsCrossed } from "lucide-react";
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
        <section className="relative overflow-hidden bg-gradient-to-br from-primary/10 via-background to-accent-3/20">
          <div aria-hidden className="absolute inset-x-0 top-0 flex h-1.5">
            <span className="flex-1 bg-primary" /><span className="flex-1 bg-accent" /><span className="flex-1 bg-accent-3" /><span className="flex-1 bg-accent-2" />
          </div>
          <div className="mx-auto flex max-w-6xl flex-col items-center gap-5 px-6 py-14 text-center sm:py-20">
            <Image src="/logo.jpg" alt="" width={112} height={112} className="rounded-full shadow-lg ring-4 ring-surface" priority />
            <h1 className="text-4xl font-semibold sm:text-6xl">{restaurantInfo.name ?? "Cafe 92"}</h1>
            <p className="max-w-xl text-lg text-muted-foreground sm:text-xl">
              {restaurantInfo.tagline ?? "Food and drinks, at your table or delivered across Lilongwe."}
            </p>
            <div className="mt-2 flex w-full flex-col gap-3 sm:w-auto sm:flex-row">
              <Link href="/menu" className="inline-flex h-13 items-center justify-center rounded-xl bg-primary px-8 text-lg font-semibold text-primary-foreground shadow-md hover:opacity-90">
                Order now
              </Link>
              <a href="#how" className="inline-flex h-13 items-center justify-center rounded-xl border border-border bg-surface px-8 text-lg font-medium hover:bg-muted">
                How it works
              </a>
            </div>
          </div>
        </section>
      )}

      <section aria-labelledby="how-h" id="how" className="mx-auto max-w-6xl scroll-mt-20 px-4 py-10 sm:px-6">
        <div className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <h2 id="how-h" className="text-3xl font-semibold">Order your way</h2>
          <Link href="/menu" className="inline-flex h-12 items-center justify-center rounded-lg bg-primary px-6 font-medium text-primary-foreground hover:opacity-90">
            View the menu
          </Link>
        </div>
        <ol className="grid gap-4 md:grid-cols-3">
          {[
            { Icon: QrCode, href: "/dine-in", title: "At the restaurant", cta: "Find your table", text: "Scan the QR code on your table, choose your food and drinks, and a waiter brings them to you." },
            { Icon: Bike, href: "/delivery", title: "Delivered in Lilongwe", cta: "See delivery areas", text: "Pick your area, add your address and we bring it to your door. Pay by cash, Airtel Money, TNM Mpamba or bank transfer." },
            { Icon: UtensilsCrossed, href: "/account", title: "Follow your order", cta: "Track my order", text: "Sign in with a nickname and phone number and watch your order move from the kitchen to your table or door." },
          ].map(({ Icon, href, title, cta, text }, i) => (
            <li key={title}>
              <Link
                href={href}
                className="group flex h-full flex-row gap-4 rounded-xl border border-border bg-surface p-5 md:flex-col lg:flex-row shadow-sm transition duration-200 hover:-translate-y-1 hover:border-primary/60 hover:shadow-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring motion-reduce:transition-none motion-reduce:hover:translate-y-0"
              >
                <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg bg-primary text-primary-foreground transition-transform duration-200 group-hover:scale-105 motion-reduce:transition-none"><Icon aria-hidden className="h-6 w-6" /></span>
                <span className="flex flex-1 flex-col">
                  <span className="font-sans text-lg font-semibold"><span className="mr-2 text-accent">{i + 1}.</span>{title}</span>
                  <span className="mt-1 text-sm text-muted-foreground">{text}</span>
                  <span className="mt-auto inline-flex items-center gap-1.5 pt-4 text-sm font-semibold text-foreground underline decoration-accent decoration-2 underline-offset-4">
                    {cta}
                    <ArrowRight aria-hidden className="h-4 w-4 text-accent transition-transform duration-200 group-hover:translate-x-1 motion-reduce:transition-none" />
                  </span>
                </span>
              </Link>
            </li>
          ))}
        </ol>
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
