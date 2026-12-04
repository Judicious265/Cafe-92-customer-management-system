import Link from "next/link";
import { getTableContext } from "@/lib/table-context";

/** Shown while a customer is ordering for a table they reached by QR code. */
export async function TableBanner() {
  const table = await getTableContext();
  if (!table) return null;
  return (
    <div className="border-b border-border bg-muted">
      <p className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-2 px-4 py-2 text-sm sm:px-6">
        <span>Ordering for <strong>table {table.label}</strong>. Your food will be brought to you.</span>
        <Link href="/t/leave" prefetch={false} className="underline">Not at this table?</Link>
      </p>
    </div>
  );
}
