import { NextRequest, NextResponse } from "next/server";
import { handleRouteError } from "@/lib/server/http/guard";
import { readSignedRequestParam } from "@/lib/server/instadm/accounts/signed-request-body";
import { handleMetaDataDeletionSignedRequest } from "@/lib/server/instadm/accounts/service";

/**
 * META INSTAGRAM USER DATA DELETION CALLBACK (`POST /api/webhooks/instagram/data-deletion`)
 *
 * Verifies Meta `signed_request` HMAC-SHA256, revokes active live connections,
 * purges stored credentials, logs a compliance confirmation receipt, and returns
 * the exact `{ url, confirmation_code }` shape required by Meta App Review.
 */
export async function POST(request: NextRequest) {
  try {
    const signedRequest = await readSignedRequestParam(request);
    const res = await handleMetaDataDeletionSignedRequest(
      signedRequest,
      request.nextUrl.origin
    );
    return NextResponse.json(
      { url: res.url, confirmation_code: res.confirmation_code },
      { status: 200, headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
