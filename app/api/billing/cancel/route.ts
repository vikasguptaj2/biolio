import { NextRequest, NextResponse } from "next/server";
import {
  requireWorkspaceAccess,
  verifySameOrigin,
  handleRouteError,
} from "@/lib/server/http/guard";
import { createAdminClient } from "@/lib/supabase/admin";

export async function POST(request: NextRequest) {
  try {
    verifySameOrigin(request);
    const ctx = await requireWorkspaceAccess({ minRole: "admin", module: "bio" });
    const db = createAdminClient();
    const { data: subscription, error: subscriptionError } = await db
      .from("subscriptions")
      .select("id")
      .eq("workspace_id", ctx.workspaceId)
      .eq("module", "bio")
      .in("status", ["active", "trialing", "past_due"])
      .lte("current_period_start", new Date().toISOString())
      .gt("current_period_end", new Date().toISOString())
      .order("current_period_start", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (subscriptionError) {
      return NextResponse.json(
        { error: { code: "LOOKUP_FAILED", message: "The current plan could not be verified." } },
        { status: 500, headers: { "Cache-Control": "no-store" } }
      );
    }
    if (!subscription) {
      return NextResponse.json(
        { error: { code: "NOT_FOUND", message: "No current prepaid Bio plan was found to cancel." } },
        { status: 404, headers: { "Cache-Control": "no-store" } }
      );
    }
    const { data, error } = await db.rpc("cancel_bio_prepaid_period", {
      p_workspace_id: ctx.workspaceId,
      p_subscription_id: subscription.id,
      p_actor_user_id: ctx.userId,
      p_actor_role: ctx.role,
    });
    const periodEnd =
      data && typeof data === "object" && !Array.isArray(data) && typeof (data as { current_period_end?: unknown }).current_period_end === "string"
        ? (data as { current_period_end: string }).current_period_end
        : null;

    if (error?.code === "P0002") {
      return NextResponse.json(
        { error: { code: "NOT_FOUND", message: "No current prepaid Bio plan was found to cancel." } },
        { status: 404, headers: { "Cache-Control": "no-store" } }
      );
    }
    if (error || !periodEnd) {
      return NextResponse.json(
        { error: { code: "CANCELLATION_FAILED", message: "The plan renewal preference could not be saved." } },
        { status: 500, headers: { "Cache-Control": "no-store" } }
      );
    }

    return NextResponse.json({
      ok: true,
      status: "scheduled_for_cancellation",
      access_until: periodEnd,
      message: `Your paid access stays active until ${new Date(periodEnd).toLocaleDateString()}. Biolio will not automatically charge you again.`,
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return handleRouteError(error);
  }
}
