import { NextRequest, NextResponse } from "next/server";
import { readBoundedText } from "@/lib/server/http/bounded-body";
import {
  requireWorkspaceAccess,
  handleRouteError,
  RouteAccessError,
  verifySameOrigin,
} from "@/lib/server/http/guard";
import { createAdminClient } from "@/lib/supabase/admin";

/**
 * DPDP DATA PORTABILITY EXPORT (`POST /api/account/export`)
 * Reference: SECURITY.md §10, ROUTES_AND_ACCESS.md §4
 *
 * Exports creator identity, workspace metadata, portfolio content, media asset
 * descriptors, visitor inquiries (excluding internal rate-limit HMACs),
 * automation rules, billing summaries, and privacy request records using explicit
 * non-secret column projections and bounded query limits.
 */
export async function POST(request: NextRequest) {
  try {
    verifySameOrigin(request);
    const rawBody = await readBoundedText(request, 2_048);
    let workspaceId: string | undefined;
    if (rawBody.trim()) {
      try {
        const parsed = JSON.parse(rawBody) as Record<string, unknown>;
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          throw new Error("Invalid JSON");
        }
        if (typeof parsed.workspaceId === "string" && parsed.workspaceId.trim()) {
          workspaceId = parsed.workspaceId.trim();
        }
      } catch {
        throw new RouteAccessError(400, "INVALID_BODY", "Export request options must be a JSON object.");
      }
    }
    const ctx = await requireWorkspaceAccess({
      minRole: "owner",
      module: "none",
      workspaceId,
    });

    const db = createAdminClient();

    const [
      profileResult,
      membershipsResult,
      bioProfileResult,
      linksResult,
      galleryResult,
      collaborationsResult,
      blogPostsResult,
      publishedVersionsResult,
      mediaAssetsResult,
      inquiriesResult,
      rulesResult,
      trackedLinksResult,
      ruleVersionLinksResult,
      contactsResult,
      deliveriesResult,
      connectionsResult,
      ruleVersionsResult,
      deliveryActionsResult,
      linkClicksResult,
      inboundEventsResult,
      sandboxMessagesResult,
      auditLogsResult,
      bufferIntegrationResult,
      subscriptionsResult,
      paymentsResult,
      checkoutSessionsResult,
      dataRequestsResult,
      notificationPreferencesResult,
    ] = await Promise.all([
      db
        .from("user_profiles")
        .select("id, email, full_name, avatar_url, account_status, created_at, updated_at")
        .eq("id", ctx.userId)
        .maybeSingle(),
      db
        .from("workspace_members")
        .select("workspace_id, role, status, created_at")
        .eq("workspace_id", ctx.workspaceId)
        .eq("user_id", ctx.userId)
        .limit(10),
      db
        .from("bio_profiles")
        .select(
          "id, workspace_id, handle, display_name, tagline, short_bio, about_story, category, location, avatar_media_id, cover_media_id, template_id, theme_config, section_order, sections_visibility, creator_metrics, seo_title, seo_description, allow_indexing, is_published, published_at, created_at, updated_at"
        )
        .eq("workspace_id", ctx.workspaceId)
        .maybeSingle(),
      db
        .from("bio_links")
        .select(
          "id, title, url, icon, link_type, platform, is_visible, is_featured, position, created_at, updated_at"
        )
        .eq("workspace_id", ctx.workspaceId)
        .order("position", { ascending: true })
        .limit(500),
      db
        .from("bio_gallery_items")
        .select(
          "id, title, caption, category, status, media_type, external_url, media_asset_id, is_featured, position, created_at, updated_at"
        )
        .eq("workspace_id", ctx.workspaceId)
        .order("position", { ascending: true })
        .limit(500),
      db
        .from("bio_collaborations")
        .select(
          "id, brand_name, category, collab_year, campaign_title, campaign_summary, case_study_url, logo_media_id, status, is_featured, position, created_at, updated_at"
        )
        .eq("workspace_id", ctx.workspaceId)
        .order("position", { ascending: true })
        .limit(500),
      db
        .from("bio_blog_posts")
        .select(
          "id, title, slug, category, excerpt, content_json, sanitized_html, cover_media_id, reading_time_minutes, seo_title, seo_description, status, published_at, created_at, updated_at"
        )
        .eq("workspace_id", ctx.workspaceId)
        .order("created_at", { ascending: false })
        .limit(500),
      db
        .from("bio_published_versions")
        .select("id, version_number, handle_at_publish, published_at")
        .eq("workspace_id", ctx.workspaceId)
        .order("version_number", { ascending: false })
        .limit(200),
      db
        .from("media_assets")
        .select(
          "id, purpose, resource_type, delivery_type, format, bytes, width, height, alt_text, lifecycle_state, created_at"
        )
        .eq("workspace_id", ctx.workspaceId)
        .order("created_at", { ascending: false })
        .limit(500),
      db
        .from("bio_contact_submissions")
        .select(
          "id, sender_name, sender_email, sender_company, inquiry_type, budget_range, message, status, created_at, updated_at"
        )
        .eq("workspace_id", ctx.workspaceId)
        .order("created_at", { ascending: false })
        .limit(500),
      db
        .from("automation_rules")
        .select(
          "id, name, status, trigger_type, post_scope, match_mode, conversa_match_mode, keywords, target_scope, is_enabled, created_at, updated_at"
        )
        .eq("workspace_id", ctx.workspaceId)
        .limit(200),
      db
        .from("instadm_tracked_links")
        .select("id, rule_id, position, slug, label, destination_url, created_at")
        .eq("workspace_id", ctx.workspaceId)
        .order("created_at", { ascending: false })
        .limit(500),
      db
        .from("instadm_rule_version_links")
        .select("id, rule_id, rule_version_id, position, slug, label, destination_url, is_active, created_at")
        .eq("workspace_id", ctx.workspaceId)
        .order("created_at", { ascending: false })
        .limit(1000),
      db
        .from("instadm_contacts")
        .select("id, connection_id, username, display_name, is_follower, interaction_count, first_seen_at, last_seen_at")
        .eq("workspace_id", ctx.workspaceId)
        .order("last_seen_at", { ascending: false })
        .limit(500),
      db
        .from("instadm_deliveries")
        .select("id, rule_id, rule_version_id, connection_id, trigger_kind, status, stage, matched_keyword, attempt_count, delivery_confirmation, reconciled_at, created_at, sent_at")
        .eq("workspace_id", ctx.workspaceId)
        .order("created_at", { ascending: false })
        .limit(500),
      db
        .from("instagram_connections")
        .select(
          "id, channel_type, provider_mode, login_product, ig_user_id, ig_username, display_name, account_type, granted_scopes, status, is_paused, webhook_subscribed, hourly_ceiling, connected_at, disconnected_at, created_at, updated_at"
        )
        .eq("workspace_id", ctx.workspaceId)
        .order("created_at", { ascending: false })
        .limit(50),
      db
        .from("instadm_rule_versions")
        .select(
          "id, rule_id, version_number, trigger_type, post_scope, media_ids, buffer_post_id, match_mode, keywords, whole_word, once_per_contact, response_config, created_at"
        )
        .eq("workspace_id", ctx.workspaceId)
        .order("created_at", { ascending: false })
        .limit(500),
      db
        .from("instadm_delivery_actions")
        .select(
          "id, delivery_id, attempt_number, action_kind, action_state, depends_on_action_id, step_tag, outcome, http_status, provider_error_code, response_summary, created_at, completed_at"
        )
        .eq("workspace_id", ctx.workspaceId)
        .order("created_at", { ascending: false })
        .limit(1000),
      db
        .from("instadm_link_clicks")
        .select(
          "id, link_id, version_link_id, delivery_id, action_id, click_attribution_kind, is_bot_suspected, clicked_at"
        )
        .eq("workspace_id", ctx.workspaceId)
        .order("clicked_at", { ascending: false })
        .limit(1000),
      db
        .from("instadm_inbound_events")
        .select(
          "id, connection_id, channel_type, provider_mode, event_kind, external_event_id, correlation_id, signature_verified, status, ignore_reason, payload_summary, event_occurred_at, received_at, processed_at"
        )
        .eq("workspace_id", ctx.workspaceId)
        .order("received_at", { ascending: false })
        .limit(500),
      db
        .from("instadm_sandbox_messages")
        .select(
          "id, connection_id, direction, kind, recipient_username, conversation_id, message_text, buttons, metadata, created_at"
        )
        .eq("workspace_id", ctx.workspaceId)
        .order("created_at", { ascending: false })
        .limit(500),
      db
        .from("instadm_audit_logs")
        .select("id, actor_user_id, action, target_type, target_id, metadata, created_at")
        .eq("workspace_id", ctx.workspaceId)
        .order("created_at", { ascending: false })
        .limit(500),
      db
        .from("instadm_buffer_integrations")
        .select("workspace_id, organization_id, organization_name, last_synced_at, created_at")
        .eq("workspace_id", ctx.workspaceId)
        .maybeSingle(),
      db
        .from("subscriptions")
        .select(
          "id, plan_id, module, billing_interval, status, current_period_start, current_period_end, cancel_at_period_end, created_at, updated_at"
        )
        .eq("workspace_id", ctx.workspaceId)
        .order("created_at", { ascending: false })
        .limit(100),
      db
        .from("payments")
        .select(
          "id, subscription_id, currency, amount_minor, refunded_amount_minor, status, receipt_number, created_at"
        )
        .eq("workspace_id", ctx.workspaceId)
        .order("created_at", { ascending: false })
        .limit(200),
      db
        .from("checkout_sessions")
        .select("id, plan_id, status, amount_minor, currency, created_at, completed_at")
        .eq("workspace_id", ctx.workspaceId)
        .order("created_at", { ascending: false })
        .limit(200),
      db
        .from("data_requests")
        .select("id, request_type, status, requester_email, created_at, completed_at")
        .eq("user_id", ctx.userId)
        .order("created_at", { ascending: false })
        .limit(50),
      db
        .from("instadm_notification_preferences")
        .select(
          "id, workspace_id, user_id, locale, token_expiring_enabled, channel_disconnected_enabled, critical_failure_enabled, weekly_digest_enabled, updated_at"
        )
        .eq("workspace_id", ctx.workspaceId)
        .eq("user_id", ctx.userId)
        .limit(10),
    ]);

    const exportQueries = [
      ["user_profiles", profileResult],
      ["workspace_members", membershipsResult],
      ["bio_profiles", bioProfileResult],
      ["bio_links", linksResult],
      ["bio_gallery_items", galleryResult],
      ["bio_collaborations", collaborationsResult],
      ["bio_blog_posts", blogPostsResult],
      ["bio_published_versions", publishedVersionsResult],
      ["media_assets", mediaAssetsResult],
      ["bio_contact_submissions", inquiriesResult],
      ["automation_rules", rulesResult],
      ["instadm_tracked_links", trackedLinksResult],
      ["instadm_rule_version_links", ruleVersionLinksResult],
      ["instadm_contacts", contactsResult],
      ["instadm_deliveries", deliveriesResult],
      ["instagram_connections", connectionsResult],
      ["instadm_rule_versions", ruleVersionsResult],
      ["instadm_delivery_actions", deliveryActionsResult],
      ["instadm_link_clicks", linkClicksResult],
      ["instadm_inbound_events", inboundEventsResult],
      ["instadm_sandbox_messages", sandboxMessagesResult],
      ["instadm_audit_logs", auditLogsResult],
      ["instadm_buffer_integrations", bufferIntegrationResult],
      ["subscriptions", subscriptionsResult],
      ["payments", paymentsResult],
      ["checkout_sessions", checkoutSessionsResult],
      ["data_requests", dataRequestsResult],
      ["instadm_notification_preferences", notificationPreferencesResult],
    ] as const;

    const failedQuery = exportQueries.find(([, result]) => result.error);
    if (failedQuery) {
      const [tableName, result] = failedQuery;
      console.error("[account/export] query failed", {
        table: tableName,
        code: result.error?.code,
      });
      throw new Error("Could not generate DPDP data export.");
    }

    const profile = profileResult.data;

    const exportBundle = {
      export_version: "1.3",
      generated_at: new Date().toISOString(),
      creator: {
        id: profile?.id ?? ctx.userId,
        email: profile?.email ?? ctx.userEmail,
        full_name: profile?.full_name ?? null,
        avatar_url: profile?.avatar_url ?? null,
        account_status: profile?.account_status ?? "active",
        created_at: profile?.created_at ?? null,
        updated_at: profile?.updated_at ?? null,
      },
      workspace: {
        id: ctx.workspaceId,
        slug: ctx.workspaceSlug,
        name: ctx.workspaceName,
        memberships: membershipsResult.data || [],
      },
      bio_studio: {
        profile: bioProfileResult.data || null,
        links: linksResult.data || [],
        gallery: galleryResult.data || [],
        collaborations: collaborationsResult.data || [],
        blog_posts: blogPostsResult.data || [],
        published_versions: publishedVersionsResult.data || [],
        media_assets: mediaAssetsResult.data || [],
        inquiries: inquiriesResult.data || [],
      },
      automation: {
        connections: connectionsResult.data || [],
        rules: rulesResult.data || [],
        rule_versions: ruleVersionsResult.data || [],
        tracked_links: trackedLinksResult.data || [],
        rule_version_links: ruleVersionLinksResult.data || [],
        contacts: contactsResult.data || [],
        deliveries: deliveriesResult.data || [],
        delivery_actions: deliveryActionsResult.data || [],
        link_clicks: linkClicksResult.data || [],
        inbound_events: inboundEventsResult.data || [],
        sandbox_messages: sandboxMessagesResult.data || [],
        audit_logs: auditLogsResult.data || [],
        buffer_integration: bufferIntegrationResult.data || null,
        notification_preferences: notificationPreferencesResult.data || [],
      },
      billing: {
        subscriptions: subscriptionsResult.data || [],
        payments: paymentsResult.data || [],
        checkout_sessions: checkoutSessionsResult.data || [],
      },
      privacy_requests: dataRequestsResult.data || [],
    };

    return new NextResponse(JSON.stringify(exportBundle, null, 2), {
      status: 200,
      headers: {
        "Content-Type": "application/json",
        "Content-Disposition": `attachment; filename="biolio-data-export-${ctx.workspaceSlug}-${Date.now()}.json"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
