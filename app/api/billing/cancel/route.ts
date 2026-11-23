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
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { data: subscription, error: subscriptionError } = await (db.from("subscriptions" as never) as any)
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
    const { data, error } = await (db.rpc as unknown as (
      name: string,
      args: Record<string, unknown>
    ) => Promise<{ data: { current_period_end?: string } | null; error: { code?: string } | null }>) (
      "cancel_bio_prepaid_period",
      {
        p_workspace_id: ctx.workspaceId,
        p_subscription_id: subscription.id,
        p_actor_user_id: ctx.userId,
        p_actor_role: ctx.role,
      }
    );

    if (error?.code === "P0002") {
      return NextResponse.json(
        { error: { code: "NOT_FOUND", message: "No current prepaid Bio plan was found to cancel." } },
        { status: 404, headers: { "Cache-Control": "no-store" } }
      );
    }
    if (error || !data?.current_period_end) {
      return NextResponse.json(
        { error: { code: "CANCELLATION_FAILED", message: "The plan renewal preference could not be saved." } },
        { status: 500, headers: { "Cache-Control": "no-store" } }
      );
    }

    return NextResponse.json({
      ok: true,
      status: "scheduled_for_cancellation",
      access_until: data.current_period_end,
      message: `Your paid access stays active until ${new Date(data.current_period_end).toLocaleDateString()}. Biolio will not automatically charge you again.`,
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return handleRouteError(error);
  }
}
