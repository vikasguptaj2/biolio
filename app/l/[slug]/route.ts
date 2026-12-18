import { NextRequest, NextResponse } from "next/server";
import { resolveClientIp } from "@/lib/server/http/client-ip";
import { registerTrackedLinkClick } from "@/lib/server/instadm/links/tracked-links";

/**
 * Public InstaDM tracked-link redirect (`GET /l/[slug]?r=<signedDeliveryRef>`).
 * Resolves only owner-saved `https://` / `http://` destinations in PostgreSQL
 * (preventing open redirects) and attributes clicks without storing raw IPs.
 */
export async function GET(
  request: NextRequest,
  context: RouteContext<"/l/[slug]">
) {
  const { slug } = await context.params;
  const ref = request.nextUrl.searchParams.get("r");
  const clientIp = resolveClientIp(request.headers);

  try {
    const res = await registerTrackedLinkClick({
      slug,
      ref,
      clientIp,
      method: request.method,
      userAgent: request.headers.get("user-agent"),
      purpose: request.headers.get("purpose"),
      secPurpose: request.headers.get("sec-purpose"),
      xMoz: request.headers.get("x-moz"),
    });

    if (!res) {
      return new NextResponse("Not Found", {
        status: 404,
        headers: { "Cache-Control": "private, no-store" },
      });
    }

    const redirect = NextResponse.redirect(res.destinationUrl, { status: 302 });
    redirect.headers.set("Cache-Control", "private, no-store");
    redirect.headers.set("Referrer-Policy", "no-referrer");
    return redirect;
  } catch {
    return new NextResponse("Temporarily unavailable", {
      status: 503,
      headers: { "Cache-Control": "no-store" },
    });
  }
}
