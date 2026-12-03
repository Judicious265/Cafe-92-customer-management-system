import { NextResponse, type NextRequest } from "next/server";
import { SESSION_COOKIE } from "@/lib/auth/cookie-name";

/**
 * Optimistic check only: if there is no session cookie at all, send the visitor to sign in
 * before rendering anything. Whether the session is actually valid is verified by the page
 * against the database; this never grants access by itself.
 */
export function proxy(request: NextRequest) {
  if (!request.cookies.has(SESSION_COOKIE)) {
    const url = new URL("/login", request.url);
    url.searchParams.set("next", request.nextUrl.pathname);
    return NextResponse.redirect(url);
  }
  return NextResponse.next();
}

export const config = { matcher: ["/account/:path*", "/checkout", "/order/:path*"] };
