import { Suspense } from "react";
import Image from "next/image";
import Link from "next/link";
import { CartLink } from "@/components/cart/cart-link";
import { AuthNav, SignInLink } from "./auth-nav";
import { MobileTabs, SiteNavLinks } from "./site-nav";

export function SiteHeader({ name }: { name: string }) {
  return (
    <>
      <header className="sticky top-0 z-30 border-b border-border bg-background/90 backdrop-blur">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-2.5 sm:px-6 sm:py-3">
          <Link href="/" className="flex min-w-0 items-center gap-2.5" aria-label={`${name} home`}>
            <Image src="/logo.jpg" alt="" width={40} height={40} className="shrink-0 rounded-full" priority />
            <span className="truncate font-display text-xl font-semibold">{name}</span>
          </Link>
          <div className="flex items-center gap-1 sm:gap-3">
            <nav aria-label="Main" className="flex items-center gap-1 sm:gap-3">
              <Suspense fallback={null}><SiteNavLinks /></Suspense>
              <CartLink className="hidden sm:inline-flex" />
              <Suspense fallback={<SignInLink />}>
                <AuthNav />
              </Suspense>
            </nav>
          </div>
        </div>
      </header>
      <Suspense fallback={null}><MobileTabs /></Suspense>
    </>
  );
}
