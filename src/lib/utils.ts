import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

/** Format a numeric MWK amount. Amounts are stored as numeric(12,2) and arrive as strings or numbers. */
export function formatMWK(amount: number | string): string {
  const n = typeof amount === "string" ? Number(amount) : amount;
  return `MWK ${new Intl.NumberFormat("en-MW", {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  }).format(Number.isFinite(n) ? n : 0)}`;
}
