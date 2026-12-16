import { CREATOR_PILOT, pausedFeature } from "@/lib/creator-pilot";
import { NextRequest, NextResponse } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  requireWorkspaceAccess,
  verifySameOrigin,
  handleRouteError,
  RouteAccessError,
} from "@/lib/server/http/guard";

/**
 * AUTHENTICATED INSTAGRAM AUTOMATION WORKFLOWS API (`GET / POST / PATCH / DELETE /api/automation/workflows`)
 *
 * Access Level: Creator Session + Workspace Member (`admin | owner`) + `instagram_automation` Module Unlocked
 * Fixes the client-side foreign-key & enum bugs:
 * 1. Auto-provisions `public.instagram_connections` when connecting or creating the first rule so
 *    `FOREIGN KEY (instagram_connection_id, workspace_id)` always succeeds.
 * 2. Normalizes `match_mode` to valid `ig_match_mode` enum (`'exact_token' | 'exact_comment' | 'contains' | 'starts_with' | 'keyword_list' | 'all_comments'`).
 * 3. Normalizes `target_scope` to valid `ig_target_scope` enum (`'all_eligible_posts' | 'specific_media'`).
 * 4. Enforces `automationMaxActiveRules` and `canUsePublicCommentReplies`.
 */

function normalizeMatchMode(
  raw?: string
):
  | "exact_token"
  | "exact_comment"
  | "contains"
  | "starts_with"
  | "keyword_list"
  | "all_comments" {
  const m = (raw || "exact_token").toLowerCase();
  if (m === "exact" || m === "exact_comment" || m === "exact_match") {
    return "exact_comment";
  }
  if (m === "starts_with") return "starts_with";
  if (m === "keyword_list") return "keyword_list";
  if (m === "all_comments") return "all_comments";
  if (m === "contains" || m === "contains_keyword") return "contains";
  return "exact_token";
}

function normalizeTargetScope(
  raw?: string
): "all_eligible_posts" | "specific_media" {
  if (raw === "specific_media" || raw === "selected_media") {
    return "specific_media";
  }
  return "all_eligible_posts";
}

export async function GET() {
  if (CREATOR_PILOT.automationPaused) return pausedFeature("automation");
  try {
    const ctx = await requireWorkspaceAccess({
      minRole: "editor",
      module: "instagram_automation",
    });
    const adminDb = createAdminClient();

    const [{ data: connections }, { data: rules }, { data: executions }] =
      await Promise.all([
        adminDb
          .from("instagram_connections")
          .select("*")
          .eq("workspace_id", ctx.workspaceId)
          .order("connected_at", { ascending: false })
          .limit(20),
        adminDb
          .from("automation_rules")
          .select("*")
          .eq("workspace_id", ctx.workspaceId)
          .order("priority", { ascending: true })
          .order("created_at", { ascending: false }),
        adminDb
          .from("automation_executions")
          .select("*")
          .eq("workspace_id", ctx.workspaceId)
          .order("created_at", { ascending: false })
          .limit(30),
      ]);

    const connectionList = connections || [];

    return NextResponse.json(
      {
        ok: true,
        workspace: {
          id: ctx.workspaceId,
          name: ctx.workspaceName,
          slug: ctx.workspaceSlug,
        },
        entitlements: ctx.entitlements,
        connections: connectionList,
        connection: connectionList[0] || null,
        rules: rules || [],
        executions: executions || [],
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    return handleRouteError(err);
  }
}

export async function POST(request: NextRequest) {
  if (CREATOR_PILOT.automationPaused) return pausedFeature("automation");
  try {
    verifySameOrigin(request);
    const ctx = await requireWorkspaceAccess({
      minRole: "admin",
      module: "instagram_automation",
    });

    const body = await request.json().catch(() => ({}));
    const action = String(body.action || "create_rule");
    const adminDb = createAdminClient();

    // Instagram accounts can only be connected or disconnected via official OAuth endpoints.
    if (action === "connect_account" || action === "disconnect_account") {
      throw new RouteAccessError(
        410,
        "DIRECT_CONNECTION_MUTATION_REMOVED",
        "Use /api/instagram/connect or /api/instagram/disconnect to manage verified Instagram connections."
      );
    }

    // Action: Create Automation Rule against an explicit verified Instagram connection
    const requestedConnectionId =
      typeof body.connectionId === "string" ? body.connectionId.trim() : "";

    let connQuery = adminDb
      .from("instagram_connections")
      .select("*")
      .eq("workspace_id", ctx.workspaceId)
      .eq("status", "connected");

    if (requestedConnectionId) {
      connQuery = connQuery.eq("id", requestedConnectionId);
    }

    const { data: matchingConns, error: connLookupErr } = await connQuery.limit(2);
    if (connLookupErr) {
      throw new RouteAccessError(
        503,
        "CONNECTION_LOOKUP_FAILED",
        "Could not verify the workspace Instagram connection."
      );
    }
    if (!matchingConns || matchingConns.length === 0) {
      throw new RouteAccessError(
        409,
        "NO_CONNECTED_INSTAGRAM_ACCOUNT",
        "Connect an Instagram Business or Creator account via OAuth before creating automations."
      );
    }
    if (!requestedConnectionId && matchingConns.length > 1) {
      throw new RouteAccessError(
        422,
        "CONNECTION_ID_REQUIRED",
        "Select which connected Instagram account this automation belongs to."
      );
    }
    const connection = matchingConns[0];

    // Check active rule quota
    const { count: activeRulesCount } = await adminDb
      .from("automation_rules")
      .select("*", { count: "exact", head: true })
      .eq("workspace_id", ctx.workspaceId)
      .eq("is_enabled", true);

    if (
      ctx.entitlements.automationMaxActiveRules !== null &&
      (activeRulesCount ?? 0) >= ctx.entitlements.automationMaxActiveRules
    ) {
      throw new RouteAccessError(
        402,
        "QUOTA_EXCEEDED",
        `Your current plan allows up to ${ctx.entitlements.automationMaxActiveRules} active automation rule(s). Upgrade on Billing to unlock more workflows.`
      );
    }

    const name = String(body.name || "Send my free city guide")
      .trim()
      .slice(0, 100);
    const rawKeywords = Array.isArray(body.keywords)
      ? body.keywords
      : String(body.keywords || "GUIDE")
          .split(",")
          .map((k: string) => k.trim().toUpperCase())
          .filter(Boolean);
    const keywords = rawKeywords.length > 0 ? rawKeywords : ["GUIDE"];
    const matchMode = normalizeMatchMode(body.matchMode);
    const targetScope = normalizeTargetScope(body.targetScope);
    const privateMessageTemplate = String(
      body.privateMessageTemplate ||
        "Thanks for asking! Here is the direct link you requested ✨"
    )
      .trim()
      .slice(0, 1000);
    const ctaButtonLabel = body.ctaButtonLabel
      ? String(body.ctaButtonLabel).trim().slice(0, 40)
      : "Open link";

    let destinationUrl: string | null = body.destinationUrl
      ? String(body.destinationUrl).trim()
      : `https://biolio.site/${ctx.workspaceSlug}`;
    if (destinationUrl) {
      let parsedDest: URL;
      try {
        parsedDest = new URL(destinationUrl);
      } catch {
        throw new RouteAccessError(422, "VALIDATION_ERROR", "destinationUrl must be a valid https:// URL.");
      }
      if (parsedDest.protocol !== "https:") {
        throw new RouteAccessError(422, "VALIDATION_ERROR", "destinationUrl must use the https:// scheme.");
      }
      destinationUrl = parsedDest.toString();
    }

    const sendPublicReply =
      ctx.entitlements.canUsePublicCommentReplies &&
      Boolean(body.sendPublicReply);
    const publicReplyTemplate =
      sendPublicReply && body.publicReplyTemplate
        ? String(body.publicReplyTemplate).trim().slice(0, 300)
        : null;
    const cooldownHours = Math.min(
      720,
      Math.max(0, Number(body.cooldownHours ?? 6))
    );

    const { data: createdRule, error: ruleErr } = await adminDb
      .from("automation_rules")
      .insert({
        workspace_id: ctx.workspaceId,
        instagram_connection_id: connection.id,
        name,
        is_enabled: true,
        priority: 100,
        target_scope: targetScope,
        match_mode: matchMode,
        keywords,
        private_message_template: privateMessageTemplate,
        cta_button_label: ctaButtonLabel,
        destination_url: destinationUrl,
        send_public_reply: sendPublicReply,
        public_reply_template: publicReplyTemplate,
        cooldown_hours: cooldownHours,
      })
      .select("*")
      .single();

    if (ruleErr) {
      throw new RouteAccessError(422, "VALIDATION_ERROR", ruleErr.message);
    }

    return NextResponse.json(
      {
        ok: true,
        rule: createdRule,
        connection,
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    return handleRouteError(err);
  }
}

export async function PATCH(request: NextRequest) {
  if (CREATOR_PILOT.automationPaused) return pausedFeature("automation");
  try {
    verifySameOrigin(request);
    const ctx = await requireWorkspaceAccess({
      minRole: "admin",
      module: "instagram_automation",
    });

    const body = await request.json().catch(() => ({}));
    const ruleId = String(body.ruleId || "").trim();
    const isEnabled = Boolean(body.isEnabled);

    if (!ruleId) {
      throw new RouteAccessError(422, "VALIDATION_ERROR", "ruleId is required.");
    }

    const adminDb = createAdminClient();
    const { data: updated, error } = await adminDb
      .from("automation_rules")
      .update({
        is_enabled: isEnabled,
        updated_at: new Date().toISOString(),
      })
      .eq("id", ruleId)
      .eq("workspace_id", ctx.workspaceId)
      .select("*")
      .single();

    if (error) {
      throw new RouteAccessError(422, "VALIDATION_ERROR", error.message);
    }

    return NextResponse.json(
      { ok: true, rule: updated },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    return handleRouteError(err);
  }
}

export async function DELETE(request: NextRequest) {
  if (CREATOR_PILOT.automationPaused) return pausedFeature("automation");
  try {
    verifySameOrigin(request);
    const ctx = await requireWorkspaceAccess({
      minRole: "admin",
      module: "instagram_automation",
    });

    const { searchParams } = new URL(request.url);
    const ruleId = searchParams.get("ruleId") || "";

    if (!ruleId) {
      throw new RouteAccessError(422, "VALIDATION_ERROR", "ruleId is required.");
    }

    const adminDb = createAdminClient();
    const { error } = await adminDb
      .from("automation_rules")
      .delete()
      .eq("id", ruleId)
      .eq("workspace_id", ctx.workspaceId);

    if (error) {
      throw new RouteAccessError(422, "VALIDATION_ERROR", error.message);
    }

    return NextResponse.json(
      { ok: true, deletedId: ruleId },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    return handleRouteError(err);
  }
}
