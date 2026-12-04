import { after, NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { recordAnalyticsEvent } from "@/lib/server/analytics/record";

interface LinkRow {
  link_id: string;
  workspace_id: string;
  bio_profile_id: string;
  url: string;
}

function isSafeDestinationUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return ["https:", "mailto:", "tel:"].includes(parsed.protocol);
  } catch {
    return false;
  }
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ token: string }> }
) {
  const { token } = await params;
  const cleanToken = (token || "").trim();

  if (!cleanToken || cleanToken.length < 4 || cleanToken.length > 64) {
    return new NextResponse("Not Found", { status: 404 });
  }

  try {
    const adminDb = createAdminClient();
    const { data, error } = await adminDb.rpc("public_bio_link", { p_token: cleanToken });
    if (error) return new NextResponse("Temporarily unavailable", { status: 503, headers: { "Cache-Control": "no-store" } });
    const link = data as LinkRow | null;
    if (!link || !isSafeDestinationUrl(link.url)) return new NextResponse("Not Found", { status: 404 });

    // Schedule click capture post-response so redirect latency stays minimal
    after(() =>
      recordAnalyticsEvent({
        workspaceId: link.workspace_id,
        bioProfileId: link.bio_profile_id,
        eventType: "bio.link_click",
        linkId: link.link_id,
        headers: request.headers,
      })
    );

    const res = NextResponse.redirect(link.url, { status: 302 });
    res.headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
    res.headers.set("Cache-Control", "no-store");
    return res;
  } catch {
    return new NextResponse("Temporarily unavailable", { status: 503 });
  }
}
