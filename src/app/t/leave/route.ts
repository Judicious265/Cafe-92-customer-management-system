import { NextResponse } from "next/server";
import { TABLE_COOKIE } from "@/lib/table-context";

/** "Not at this table?": forget the table and go back to the menu (delivery ordering). */
export async function GET(request: Request) {
  const res = NextResponse.redirect(new URL("/menu", request.url));
  res.cookies.delete(TABLE_COOKIE);
  return res;
}
