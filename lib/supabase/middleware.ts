import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import type { Database } from "@/src/types/database.types";
import { authTemporarilyUnavailable } from "@/lib/creator-auth-flow";
import { authUnavailable } from "@/lib/server/auth/redirect";
import { ADMIN_COOKIE_NAME } from "@/lib/admin-auth";

export async function updateSession(request: NextRequest) {
  const pathname = request.nextUrl.pathname;
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-pathname", pathname);

  let response = NextResponse.next({
    request: {
      headers: requestHeaders,
    },
  });

  // 1. Admin routes: check opaque/signed cookie presence without calling Supabase Auth
  if (pathname.startsWith("/admin")) {
    response.headers.set("X-Robots-Tag", "noindex, nofollow");
    response.headers.set("Cache-Control", "no-store");
    if (!pathname.startsWith("/admin/login")) {
      const adminCookie = request.cookies.get(ADMIN_COOKIE_NAME)?.value;
      if (!adminCookie) {
        const redirectUrl = request.nextUrl.clone();
        redirectUrl.pathname = "/admin/login";
        return NextResponse.redirect(redirectUrl);
      }
    }
    return response;
  }

  // 2. Creator Dashboard & Onboarding routes: refresh Supabase session
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseAnonKey =
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  if (!supabaseUrl || !supabaseAnonKey) {
    return authUnavailable(pathname + request.nextUrl.search);
  }

  const supabase = createServerClient<Database>(supabaseUrl, supabaseAnonKey, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(
        cookiesToSet: Array<{
          name: string;
          value: string;
          options?: Record<string, unknown>;
        }>
      ) {
        cookiesToSet.forEach(({ name, value }) =>
          request.cookies.set(name, value)
        );
        requestHeaders.set("cookie", request.cookies.toString());
        response = NextResponse.next({
          request: {
            headers: requestHeaders,
          },
        });
        cookiesToSet.forEach(({ name, value, options }) =>
          response.cookies.set(
            name,
            value,
            options as Parameters<typeof response.cookies.set>[2]
          )
        );
      },
    },
  });

  const result = await supabase.auth.getUser().catch(() => null);
  if (!result || authTemporarilyUnavailable(result.error)) return authUnavailable(pathname + request.nextUrl.search);
  const user = result.data.user;
  response.headers.set("Cache-Control", "private, no-store");

  if (
    (pathname.startsWith("/dashboard") || pathname.startsWith("/onboarding")) &&
    !user
  ) {
    const redirectUrl = request.nextUrl.clone();
    redirectUrl.pathname = "/signin";
    redirectUrl.search = "";
    redirectUrl.searchParams.set("next", pathname + request.nextUrl.search);
    const redirect = NextResponse.redirect(redirectUrl);
    redirect.headers.set("Cache-Control", "private, no-store");
    for (const cookie of response.cookies.getAll()) redirect.cookies.set(cookie);
    return redirect;
  }

  return response;
}
