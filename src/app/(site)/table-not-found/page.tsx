import type { Metadata } from "next";
import Link from "next/link";
import { Button } from "@/components/ui/button";

export const metadata: Metadata = { title: "Table code not recognised", robots: { index: false, follow: false } };

export default function TableNotFound() {
  return (
    <main className="mx-auto w-full max-w-xl px-4 py-16 text-center sm:px-6">
      <h1 className="text-3xl font-semibold">We couldn’t find that table</h1>
      <p className="mt-3 text-muted-foreground">
        This QR code is not valid any more. Please ask a member of staff for help, or browse the menu and order for delivery.
      </p>
      <Button asChild className="mt-6"><Link href="/menu">View the menu</Link></Button>
    </main>
  );
}
