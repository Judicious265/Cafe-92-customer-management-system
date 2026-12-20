/** Date ranges for reports, in Cafe 92 local time (Africa/Blantyre, UTC+2, no daylight saving). */

export type DateRange = { from: string; to: string };
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const DAY = 86_400_000;

export function isIsoDate(v: unknown): v is string {
  if (typeof v !== "string" || !ISO.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

export function addDays(iso: string, n: number): string {
  return new Date(new Date(`${iso}T00:00:00Z`).getTime() + n * DAY).toISOString().slice(0, 10);
}

export function localToday(now: Date): string {
  return new Date(now.getTime() + 2 * 3_600_000).toISOString().slice(0, 10);
}

export const PRESETS = [
  { key: "today", label: "Today" },
  { key: "7d", label: "Last 7 days" },
  { key: "30d", label: "Last 30 days" },
  { key: "month", label: "This month" },
] as const;

export function presetRange(key: string, today: string): DateRange | null {
  switch (key) {
    case "today": return { from: today, to: today };
    case "7d": return { from: addDays(today, -6), to: today };
    case "30d": return { from: addDays(today, -29), to: today };
    case "month": return { from: `${today.slice(0, 7)}-01`, to: today };
    default: return null;
  }
}

/** Reads ?from=&to= (or ?preset=). Anything invalid falls back to the last 7 days; returns the problem so the page can say so. */
export function parseRange(params: { from?: unknown; to?: unknown; preset?: unknown }, today: string): { range: DateRange; problem?: string } {
  const fallback = presetRange("7d", today)!;
  const preset = typeof params.preset === "string" ? presetRange(params.preset, today) : null;
  if (preset) return { range: preset };
  if (params.from === undefined && params.to === undefined) return { range: fallback };
  if (!isIsoDate(params.from) || !isIsoDate(params.to)) return { range: fallback, problem: "Choose a valid start and end date." };
  if (params.to < params.from) return { range: fallback, problem: "The end date cannot be before the start date." };
  if (params.to > today) return { range: fallback, problem: "The end date cannot be in the future." };
  if ((Date.parse(params.to) - Date.parse(params.from)) / DAY > 365) return { range: fallback, problem: "Choose a period of one year or less." };
  return { range: { from: params.from, to: params.to } };
}
