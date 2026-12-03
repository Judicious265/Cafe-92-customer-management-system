import { Suspense } from "react";
import Image from "next/image";
import Link from "next/link";
import { CartLink } from "@/components/cart/cart-link";
import { AuthNav, SignInLink } from "./auth-nav";

const NAV = [
  { href: "/", label: "Home" },
  { href: "/menu", label: "Menu" },
  { href: "/#visit", label: "Visit us" },
];

export function SiteHeader({ name }: { name: string }) {
  return (
    <header className="sticky top-0 z-30 border-b border-border bg-background/90 backdrop-blur">
      <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-4 py-3 sm:px-6">
        <Link href="/" className="flex items-center gap-3" aria-label={`${name} home`}>
          <Image src="/logo.jpg" alt="" width={44} height={44} className="rounded-full" priority />
          <span className="font-display text-xl font-semibold">{name}</span>
        </Link>
        <nav aria-label="Main" className="flex items-center gap-1 sm:gap-3">
          {NAV.map((n) => (
            <Link
              key={n.href}
              href={n.href}
              className="rounded-lg px-3 py-2 text-sm font-medium hover:bg-muted"
            >
              {n.label}
            </Link>
          ))}
          <CartLink />
          <Suspense fallback={<SignInLink />}>
            <AuthNav />
          </Suspense>
        </nav>
      </div>
    </header>
  );
}
