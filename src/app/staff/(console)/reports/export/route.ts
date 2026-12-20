import { NextResponse } from "next/server";
import { allow } from "@/lib/auth/rate-limit";
import { toCsv } from "@/lib/reports/csv";
import { parseRange, localToday } from "@/lib/reports/range";
import { SECTIONS, sectionTable, type Report, type Section } from "@/lib/reports/report";
import { createClient } from "@/lib/supabase/server";

/** CSV download of one report section. The database checks the reports permission on every call. */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const section = url.searchParams.get("section") as Section | null;
  if (!section || !SECTIONS.includes(section)) return new NextResponse("Unknown report.", { status: 400 });
  const sb = await createClient();
  const { data: { user } } = await sb.auth.getUser();
  if (!user) return new NextResponse("Sign in to download reports.", { status: 401 });
  if (!(await allow(`report-export:${user.id}`, 30, 600))) return new NextResponse("Too many downloads. Please wait a few minutes.", { status: 429 });
  const { range, problem } = parseRange({ from: url.searchParams.get("from") ?? undefined, to: url.searchParams.get("to") ?? undefined }, localToday(new Date()));
  if (problem) return new NextResponse(problem, { status: 400 });
  const { data, error } = await sb.rpc("analytics_report", { p_from: range.from, p_to: range.to });
  if (error || !data) return new NextResponse(error?.message?.includes("cannot open reports") ? "You cannot download reports." : "Could not build the report.", { status: error?.message?.includes("cannot open reports") ? 403 : 500 });
  const { header, rows } = sectionTable(data as Report, section);
  return new NextResponse(toCsv(header, rows), {
    headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="cafe92-${section}-${range.from}-to-${range.to}.csv"`, "cache-control": "private, no-store" },
  });
}
