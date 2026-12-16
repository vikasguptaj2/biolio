import { NextRequest, NextResponse } from "next/server";
import { handleRouteError } from "@/lib/server/http/guard";
import { readSignedRequestParam } from "@/lib/server/instadm/accounts/signed-request-body";
import { handleMetaDeauthorizeSignedRequest } from "@/lib/server/instadm/accounts/service";

/**
 * META INSTAGRAM DEAUTHORIZE CALLBACK (`POST /api/webhooks/instagram/deauthorize`)
 *
 * Verifies Meta `signed_request` HMAC-SHA256 using `INSTAGRAM_APP_SECRET`
 * (or fallback `META_APP_SECRET`), purges stored credentials, marks matching
 * active live connections revoked, and pauses dependent rules.
 */
export async function POST(request: NextRequest) {
  try {
    const signedRequest = await readSignedRequestParam(request);
    const res = await handleMetaDeauthorizeSignedRequest(signedRequest);
    return NextResponse.json(res, {
      status: 200,
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
