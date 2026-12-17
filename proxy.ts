import { NextResponse, type NextRequest } from "next/server";
import { updateSession } from "@/lib/supabase/middleware";
import { creatorHandlePattern, fetchPublicBioByHandle } from "@/lib/server/bio/public";
import { normalizePortfolioImageUrl } from "@/lib/portfolio-image";
import { parsePublicVideoLink } from "@/lib/video-links";

const WORK_ID_REGEX = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const BLOG_SLUG_REGEX = /^[a-z0-9][a-z0-9-]{0,79}$/;
const STATIC_EXTENSIONS = /\.(?:ico|png|jpg|jpeg|webp|svg|avif|css|js|map|txt|xml|woff2?)$/i;
const STATIC_ROOT_SEGMENTS = new Set([
  "admin",
  "api",
  "auth",
  "automation",
  "bio",
  "contact",
  "dashboard",
  "faq",
  "forgot-password",
  "invite",
  "l",
  "onboarding",
  "pricing",
  "privacy",
  "r",
  "refunds",
  "reset-password",
  "signin",
  "signup",
  "templates",
  "terms",
  "favicon.ico",
  "robots.txt",
  "sitemap.xml",
]);

const NOT_FOUND_HTML = `<!DOCTYPE html>
<html lang="en" class="h-full antialiased">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="robots" content="noindex, nofollow" />
  <title>Creator page unavailable | Biolio</title>
</head>
<body style="margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;padding:24px;background:#fffdf8;color:#211b29;font-family:system-ui,-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;">
  <main style="width:100%;max-width:448px;border:1px solid #e5dcd1;border-radius:16px;background:#f8f4ed;padding:32px;text-align:center;">
    <p style="margin:0;font-size:24px;font-weight:800;letter-spacing:-0.02em;">biolio<span style="color:#f36b3f;">.</span></p>
    <h1 style="margin:16px 0 0;font-size:28px;font-weight:600;line-height:1.2;">Creator page unavailable</h1>
    <p style="margin:8px 0 0;font-size:14px;line-height:1.5;color:#7c727e;">This Biolio handle has not been published yet or is currently unavailable.</p>
    <div style="margin-top:24px;display:flex;flex-wrap:wrap;justify-content:center;gap:12px;">
      <a href="/" style="border-radius:12px;background:#211b29;color:#ffffff;padding:10px 20px;font-size:12px;font-weight:700;text-decoration:none;">Explore Biolio</a>
      <a href="/signup" style="border-radius:12px;border:1px solid #d8cec2;background:#ffffff;color:#211b29;padding:10px 20px;font-size:12px;font-weight:700;text-decoration:none;">Claim this handle</a>
    </div>
  </main>
</body>
</html>`;

function publicNotFoundResponse(request: NextRequest): NextResponse {
  const isProd = process.env.NODE_ENV === "production";
  const host = (request.headers.get("host") || request.nextUrl.host || "").toLowerCase();
  const isLoopback = /^(?:localhost|127\.0\.0\.1)(?::\d+)?$/i.test(host);
  const proto = (request.headers.get("x-forwarded-proto") || request.nextUrl.protocol.replace(":", "")).toLowerCase();
  const enforceHttps = isProd && !isLoopback && proto === "https";
  const csp = [
    "default-src 'self'",
    "base-uri 'self'",
    "object-src 'none'",
    "frame-ancestors 'self'",
    "style-src 'self' 'unsafe-inline'",
    ...(enforceHttps ? ["upgrade-insecure-requests"] : []),
  ].join("; ");

  return new NextResponse(NOT_FOUND_HTML, {
    status: 404,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Robots-Tag": "noindex, nofollow",
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "SAMEORIGIN",
      "Referrer-Policy": "strict-origin-when-cross-origin",
      "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
      "Content-Security-Policy": csp,
      ...(enforceHttps
        ? { "Strict-Transport-Security": "max-age=63072000; includeSubDomains; preload" }
        : {}),
    },
  });
}

function safeDecodeSegment(segment: string): string | null {
  try {
    return decodeURIComponent(segment).trim().toLowerCase();
  } catch {
    return null;
  }
}

async function resolvePublicRouteResponse(request: NextRequest): Promise<NextResponse> {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return NextResponse.next();
  }

  const pathname = request.nextUrl.pathname;
  if (pathname === "/" || STATIC_EXTENSIONS.test(pathname)) {
    return NextResponse.next();
  }

  const segments = pathname.split("/").filter(Boolean);
  if (segments.length === 0) return NextResponse.next();

  const handle = safeDecodeSegment(segments[0]);
  if (!handle) return publicNotFoundResponse(request);
  if (STATIC_ROOT_SEGMENTS.has(handle)) return NextResponse.next();
  if (!creatorHandlePattern.test(handle)) {
    return publicNotFoundResponse(request);
  }

  const isRoot = segments.length === 1;
  const isBlog = segments.length === 3 && segments[1] === "blog";
  const isWork = segments.length === 3 && segments[1] === "work";
  if (!isRoot && !isBlog && !isWork) {
    return publicNotFoundResponse(request);
  }

  let subResource = "";
  if (isBlog) {
    const decodedSlug = safeDecodeSegment(segments[2]);
    if (!decodedSlug || !BLOG_SLUG_REGEX.test(decodedSlug)) return publicNotFoundResponse(request);
    subResource = decodedSlug;
  } else if (isWork) {
    const decodedId = safeDecodeSegment(segments[2]);
    if (!decodedId || !WORK_ID_REGEX.test(decodedId)) return publicNotFoundResponse(request);
    subResource = decodedId;
  }

  try {
    const { data: bio, error } = await fetchPublicBioByHandle(handle);
    if (error) return NextResponse.next();
    if (!bio) return publicNotFoundResponse(request);

    if (
      bio.status === "redirect" &&
      bio.redirect_to &&
      creatorHandlePattern.test(bio.redirect_to) &&
      bio.redirect_to !== handle
    ) {
      const suffix = isBlog
        ? `/blog/${encodeURIComponent(subResource)}`
        : isWork
          ? `/work/${subResource}`
          : "";
      return NextResponse.redirect(new URL(`/${bio.redirect_to}${suffix}`, request.url), 307);
    }

    if (bio.status !== "ok" || !bio.snapshot) return publicNotFoundResponse(request);

    if (isBlog) {
      const hasPost = Array.isArray(bio.snapshot.blog_posts) &&
        bio.snapshot.blog_posts.some((item) => item?.slug?.toLowerCase() === subResource);
      if (!hasPost) return publicNotFoundResponse(request);
    } else if (isWork) {
      const project = Array.isArray(bio.snapshot.gallery)
        ? bio.snapshot.gallery.find((item) => item?.id === subResource)
        : undefined;
      if (!project) return publicNotFoundResponse(request);
      const media = project.external_url || project.media_url;
      const validAsset = project.media_type === "video_embed"
        ? Boolean(parsePublicVideoLink(media)?.canonicalUrl)
        : Boolean(normalizePortfolioImageUrl(media));
      if (!validAsset) return publicNotFoundResponse(request);
    }

    return NextResponse.next();
  } catch {
    return NextResponse.next();
  }
}

/**
 * Next.js 16 Proxy (`proxy.ts`)
 * - Protects private creator (`/dashboard/*`, `/onboarding`) and `/admin/*` sessions.
 * - Pre-validates public Bio handle, blog, and work routes before Cache Components
 *   streaming commits HTTP 200 shell headers, returning real HTTP 404 on missing pages.
 * - Excludes `/api/*`, `/auth/*`, `/l/*`, `/r/*`, static marketing pages, and assets (Audit B-09).
 */
export async function proxy(request: NextRequest) {
  const pathname = request.nextUrl.pathname;
  if (
    pathname.startsWith("/dashboard") ||
    pathname.startsWith("/onboarding") ||
    pathname.startsWith("/admin")
  ) {
    return await updateSession(request);
  }
  return await resolvePublicRouteResponse(request);
}

export const config = {
  matcher: [
    "/dashboard/:path*",
    "/onboarding",
    "/admin/:path*",
    "/((?!api/|_next/|auth/|l/|r/|templates/|favicon\\.ico|robots\\.txt|sitemap\\.xml).*)",
  ],
};
