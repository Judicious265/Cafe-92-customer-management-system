import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { SESSION_COOKIE } from "@/lib/auth/cookie-name";

/**
 * Customer pages: optimistic check only. With no session cookie at all, send the visitor to sign in
 * before rendering anything. Whether the session is valid is verified by the page against the database.
 *
 * Staff pages: refresh the Supabase Auth session cookie and require a signed-in user. The staff role
 * is checked again on the page (and by the database), so this never grants access by itself.
 */
export async function proxy(request: NextRequest) {
  const path = request.nextUrl.pathname;

  if (path.startsWith("/staff")) {
    let response = NextResponse.next({ request });
    const supabase = createServerClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
      {
        cookies: {
          getAll: () => request.cookies.getAll(),
          setAll: (toSet) => {
            toSet.forEach(({ name, value }) => request.cookies.set(name, value));
            response = NextResponse.next({ request });
            toSet.forEach(({ name, value, options }) => response.cookies.set(name, value, options));
          },
        },
      },
    );
    const { data: { user } } = await supabase.auth.getUser();
    if (!user && path !== "/staff/login") return NextResponse.redirect(new URL("/staff/login", request.url));
    if (user && path === "/staff/login") return NextResponse.redirect(new URL("/staff", request.url));
    return response;
  }

  if (!request.cookies.has(SESSION_COOKIE)) {
    const url = new URL("/login", request.url);
    url.searchParams.set("next", request.nextUrl.pathname);
    return NextResponse.redirect(url);
  }
  return NextResponse.next();
}

export const config = { matcher: ["/account/:path*", "/checkout", "/order/:path*", "/staff/:path*", "/staff"] };
