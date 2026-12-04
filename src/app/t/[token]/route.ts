import { NextResponse } from "next/server";
import { getTableByToken } from "@/lib/data/orders";
import { TABLE_COOKIE, TABLE_COOKIE_MAX_AGE } from "@/lib/table-context";

/** QR landing: remember the table, then show the menu. */
export async function GET(request: Request, ctx: RouteContext<"/t/[token]">) {
  const { token } = await ctx.params;
  const table = await getTableByToken(token);
  if (!table) return NextResponse.redirect(new URL("/table-not-found", request.url));
  const res = NextResponse.redirect(new URL("/menu", request.url));
  res.cookies.set(TABLE_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: TABLE_COOKIE_MAX_AGE,
  });
  return res;
}
