"use client";

export function PrintButton() {
  return <button type="button" onClick={() => window.print()} className="h-9 rounded-lg border border-border bg-surface px-3 text-sm">Print</button>;
}
