import type { Metadata } from "next";
import { RecoverForm } from "@/components/auth/recover-form";

export const metadata: Metadata = { title: "Reset PIN or password", robots: { index: false, follow: false } };

export default function RecoverPage() {
  return <RecoverForm />;
}
