import type { Metadata } from "next";
import { StaffLoginForm } from "@/components/staff/staff-login-form";

export const metadata: Metadata = { title: "Staff sign in" };

export default function StaffLoginPage() {
  return (
    <main className="mx-auto w-full max-w-md px-4 py-16">
      <h1 className="text-3xl font-semibold">Staff sign in</h1>
      <p className="mt-2 text-sm text-muted-foreground">For Cafe 92 employees only. Customers sign in on the main site.</p>
      <StaffLoginForm />
    </main>
  );
}
