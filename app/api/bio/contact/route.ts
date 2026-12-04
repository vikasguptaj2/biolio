import { readBoundedText } from "@/lib/server/http/bounded-body";
import { after, NextRequest, NextResponse } from "next/server";
import crypto from "crypto";
import { createAdminClient } from "@/lib/supabase/admin";
import { getServerEnv } from "@/lib/server/config/env";
import { recordAnalyticsEvent } from "@/lib/server/analytics/record";
import { resolveClientIp } from "@/lib/server/http/client-ip";
import { handleRouteError, RouteAccessError, verifySameOrigin } from "@/lib/server/http/guard";

export async function POST(request: NextRequest) {
  try {
    verifySameOrigin(request);
    const rawBody = await readBoundedText(request, 12_288);
    let body: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(rawBody || "{}");
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Invalid body");
      body = parsed as Record<string, unknown>;
    } catch {
      return NextResponse.json({ error: { code: "INVALID_BODY", message: "Inquiry must be valid JSON." } }, { status: 400 });
    }
    const handle = String(body.handle || "").trim().toLowerCase();
    const senderName = String(body.senderName || "").trim().slice(0, 100);
    const senderEmail = String(body.senderEmail || "").trim().toLowerCase().slice(0, 255);
    const message = String(body.message || "").trim().slice(0, 2000);
    const company = body.company ? String(body.company).trim().slice(0, 100) : null;
    const budgetRange = body.budgetRange ? String(body.budgetRange).trim().slice(0, 50) : null;
    const honeypot = body.website_url || body.hp_field || "";

    // 1. Bot honeypot trap
    if (honeypot) {
      // Silently return 200 to trick scrapers
      return NextResponse.json({ ok: true, submitted: true });
    }

    if (!handle || !senderName || !senderEmail || !message) {
      return NextResponse.json(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: "handle, senderName, senderEmail, and message are required.",
          },
        },
        { status: 422 }
      );
    }

    if (message.length < 5) {
      return NextResponse.json(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: "Message must be at least 5 characters.",
          },
        },
        { status: 422 }
      );
    }

    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(senderEmail)) {
      return NextResponse.json(
        { error: { code: "VALIDATION_ERROR", message: "Invalid email format." } },
        { status: 422 }
      );
    }

    const requestId = body.requestId || crypto.randomUUID();
    if (typeof requestId !== "string" || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(requestId)) throw new RouteAccessError(422, "INVALID_INQUIRY", "This inquiry has an invalid request ID.");
    const adminDb = createAdminClient();

    const { data: inquiryFlag, error: flagError } = await adminDb
      .from("feature_flags")
      .select("is_enabled")
      .eq("key", "feature.public_contact_inquiries")
      .maybeSingle();

    if (flagError) {
      throw new RouteAccessError(503, "PROVIDER_NOT_READY", "Inquiry availability could not be verified.");
    }
    if (inquiryFlag && !inquiryFlag.is_enabled) {
      throw new RouteAccessError(403, "FEATURE_DISABLED", "Public contact inquiries are currently disabled.");
    }

    const env = getServerEnv();
    if (env.VISITOR_HASH_SALT.length < 32) {
      return NextResponse.json({ error: { code: "PROVIDER_NOT_READY", message: "Inquiry protection is not configured." } }, { status: 503 });
    }
    const clientIp = resolveClientIp(request.headers);
    const ipHash = crypto
      .createHmac("sha256", env.VISITOR_HASH_SALT)
      .update(clientIp)
      .digest("hex");

    const { data, error } = await adminDb.rpc("submit_bio_inquiry", {
      p_handle: handle,
      p_request_id: requestId,
      p_ip_hash: ipHash,
      p_name: senderName,
      p_email: senderEmail,
      p_company: company ?? "",
      p_budget: budgetRange ?? "",
      p_message: message,
    });
    const result = data as { code: string; receipt: string; new: boolean; workspace_id: string; bio_profile_id: string } | null;
    if (error || !result) throw new RouteAccessError(503, "SUBMISSION_FAILED", "Delivery could not be confirmed. Retry to check the same inquiry.");
    if (result.code === "RATE_LIMITED") return NextResponse.json({ error: { code: result.code, message: "Please wait 15 minutes before sending another inquiry." } }, { status: 429, headers: { "Retry-After": "900", "Cache-Control": "no-store" } });
    if (result.code === "NOT_FOUND") throw new RouteAccessError(404, result.code, "This profile is not accepting inquiries.");
    if (result.code === "CONFLICT") throw new RouteAccessError(409, result.code, "This inquiry was already submitted with different details.");
    if (result.code !== "DELIVERED") throw new RouteAccessError(422, "INVALID_INQUIRY", "Please review the contact details and message.");
    if (result.new) {
      after(() =>
        recordAnalyticsEvent({
          workspaceId: result.workspace_id,
          bioProfileId: result.bio_profile_id,
          eventType: "bio.contact_submit",
          headers: request.headers,
        })
      );
    }
    return NextResponse.json({ ok: true, submitted: true, receipt: result.receipt }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof RouteAccessError) return handleRouteError(error);
    return NextResponse.json(
      { error: { code: "INTERNAL_ERROR", message: "Inquiry submission failed." } },
      { status: 500 }
    );
  }
}
