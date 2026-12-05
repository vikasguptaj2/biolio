import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { readBoundedJson } from "@/lib/server/http/bounded-body";
import {
  requireWorkspaceAccess,
  verifySameOrigin,
  handleRouteError,
  RouteAccessError,
} from "@/lib/server/http/guard";

const VALID_STATUSES = ["new", "read", "replied", "archived", "spam"] as const;
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
type InquiryStatus = (typeof VALID_STATUSES)[number];

export async function GET(request: NextRequest) {
  try {
    const ctx = await requireWorkspaceAccess({
      minRole: "editor",
      module: "bio",
    });

    const { searchParams } = new URL(request.url);
    const status = searchParams.get("status") || "all";
    const search = (searchParams.get("q") || "").trim().toLowerCase();

    const db = createAdminClient();

    let query = db
      .from("bio_contact_submissions")
      .select("id, sender_name, sender_email, sender_company, inquiry_type, budget_range, message, status, created_at, updated_at")
      .eq("workspace_id", ctx.workspaceId)
      .order("created_at", { ascending: false });

    if (status !== "all" && VALID_STATUSES.includes(status as InquiryStatus)) {
      query = query.eq("status", status as InquiryStatus);
    }

    const { data: rawInquiries, error } = await query.limit(100);

    if (error) {
      throw new RouteAccessError(503, "INQUIRIES_UNAVAILABLE", "Inquiries could not be loaded. Please retry shortly.");
    }

    let inquiries = rawInquiries || [];

    if (search) {
      inquiries = inquiries.filter(
        (i) =>
          i.sender_name.toLowerCase().includes(search) ||
          i.sender_email.toLowerCase().includes(search) ||
          i.message.toLowerCase().includes(search) ||
          (i.sender_company && i.sender_company.toLowerCase().includes(search))
      );
    }

    return NextResponse.json(
      { ok: true, inquiries },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    return handleRouteError(err);
  }
}

export async function PATCH(request: NextRequest) {
  try {
    verifySameOrigin(request);
    const ctx = await requireWorkspaceAccess({
      minRole: "editor",
      module: "bio",
    });

    const body = await readBoundedJson(request, 8_192, "Invalid inquiry update payload.");
    const inquiryId = typeof body.id === "string" ? body.id.trim() : "";
    const newStatus = typeof body.status === "string" ? body.status.trim().toLowerCase() as InquiryStatus : "" as InquiryStatus;

    if (!UUID_REGEX.test(inquiryId) || !VALID_STATUSES.includes(newStatus)) {
      throw new RouteAccessError(
        422,
        "VALIDATION_ERROR",
        `Valid inquiry id and status (${VALID_STATUSES.join(", ")}) required.`
      );
    }

    const db = createAdminClient();

    const { data: updated, error } = await db
      .from("bio_contact_submissions")
      .update({
        status: newStatus,
        updated_at: new Date().toISOString(),
      })
      .eq("id", inquiryId)
      .eq("workspace_id", ctx.workspaceId)
      .select("id, status, updated_at")
      .maybeSingle();

    if (error) {
      throw new RouteAccessError(503, "INQUIRY_UPDATE_FAILED", "Inquiry status could not be updated. Please retry shortly.");
    }
    if (!updated) {
      throw new RouteAccessError(404, "NOT_FOUND", "Inquiry not found in this workspace.");
    }

    return NextResponse.json(
      { ok: true, inquiry: updated },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    return handleRouteError(err);
  }
}
