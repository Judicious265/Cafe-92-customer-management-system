import { Suspense } from "react";
import type { Metadata } from "next";

export const metadata: Metadata = { title: { default: "Staff", template: "%s · Cafe 92 staff" }, robots: { index: false, follow: false } };

export default function StaffLayout({ children }: LayoutProps<"/staff">) {
  return (
    <div className="min-h-screen bg-background">
      <Suspense fallback={<div aria-busy="true" className="mx-auto h-64 max-w-6xl animate-pulse p-6" />}>{children}</Suspense>
    </div>
  );
}
