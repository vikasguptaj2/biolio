import { NextRequest, NextResponse } from "next/server";
import {
  EXPORT_LIMITS,
  fetchBoundedExportPages,
  POSTGREST_EXPORT_PAGE_SIZE,
  redactManualMessageSendExportRow,
  type ExportTableName,
  type RedactedManualMessageSendExportRow,
} from "@/lib/server/account/export-core";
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
 * automation rules, non-secret manual message ledger entries, billing summaries,
 * and privacy request records using bounded pagination (`<= 500` rows per page,
 * strictly below Supabase API `max_rows = 1000`) and authoritative exact-count
 * completeness tracking.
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
      manualMessageSendsResult,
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
      fetchBoundedExportPages({
        cap: EXPORT_LIMITS.workspace_members,
        fetchPage: (from, to, wantCount) =>
          db
            .from("workspace_members")
            .select("workspace_id, role, status, created_at", wantCount ? { count: "exact" } : undefined)
            .eq("workspace_id", ctx.workspaceId)
            .eq("user_id", ctx.userId)
            .order("created_at", { ascending: true })
            .order("workspace_id", { ascending: true })
            .range(from, to),
      }),
      db
        .from("bio_profiles")
        .select(
          "id, workspace_id, handle, display_name, tagline, short_bio, about_story, category, location, avatar_media_id, cover_media_id, template_id, theme_config, section_order, sections_visibility, creator_metrics, seo_title, seo_description, allow_indexing, is_published, published_at, created_at, updated_at"
        )
        .eq("workspace_id", ctx.workspaceId)
        .maybeSingle(),
      fetchBoundedExportPages({
        cap: EXPORT_LIMITS.bio_links,
        fetchPage: (from, to, wantCount) =>
          db
            .from("bio_links")
            .select(
              "id, title, url, icon, link_type, platform, is_visible, is_featured, position, created_at, updated_at",
              wantCount ? { count: "exact" } : undefined
            )
            .eq("workspace_id", ctx.workspaceId)
            .order("position", { ascending: true })
            .order("id", { ascending: true })
            .range(from, to),
      }),
      fetchBoundedExportPages({
        cap: EXPORT_LIMITS.bio_gallery_items,
        fetchPage: (from, to, wantCount) =>
          db
            .from("bio_gallery_items")
            .select(
              "id, title, caption, category, status, media_type, external_url, media_asset_id, is_featured, position, created_at, updated_at",
              wantCount ? { count: "exact" } : undefined
            )
            .eq("workspace_id", ctx.workspaceId)
            .order("position", { ascending: true })
            .order("id", { ascending: true })
            .range(from, to),
      }),
      fetchBoundedExportPages({
        cap: EXPORT_LIMITS.bio_collaborations,
        fetchPage: (from, to, wantCount) =>
          db
            .from("bio_collaborations")
            .select(
              "id, brand_name, category, collab_year, campaign_title, campaign_summary, case_study_url, logo_media_id, status, is_featured, position, created_at, updated_at",
              wantCount ? { count: "exact" } : undefined
            )
            .eq("workspace_id", ctx.workspaceId)
            .order("position", { ascending: true })
            .order("id", { ascending: true })
            .range(from, to),
      }),
      fetchBoundedExportPages({
        cap: EXPORT_LIMITS.bio_blog_posts,
        fetchPage: (from, to, wantCount) =>
          db
            .from("bio_blog_posts")
            .select(
              "id, title, slug, category, excerpt, content_json, sanitized_html, cover_media_id, reading_time_minutes, seo_title, seo_description, status, published_at, created_at, updated_at",
              wantCount ? { count: "exact" } : undefined
            )
            .eq("workspace_id", ctx.workspaceId)
            .order("created_at", { ascending: false })
            .order("id", { ascending: false })
            .range(from, to),
      }),
      fetchBoundedExportPages({
        cap: EXPORT_LIMITS.bio_published_versions,
        fetchPage: (from, to, wantCount) =>
          db
            .from("bio_published_versions")
            .select(
              "id, version_number, handle_at_publish, published_at",
              wantCount ? { count: "exact" } : undefined
            )
            .eq("workspace_id", ctx.workspaceId)
            .order("version_number", { ascending: false })
            .order("id", { ascending: false })
            .range(from, to),
      }),
      fetchBoundedExportPages({
        cap: EXPORT_LIMITS.media_assets,
        fetchPage: (from, to, wantCount) =>
          db
            .from("media_assets")
            .select(
              "id, purpose, resource_type, delivery_type, format, bytes, width, height, alt_text, lifecycle_state, created_at",
              wantCount ? { count: "exact" } : undefined
            )
            .eq("workspace_id", ctx.workspaceId)
            .order("created_at", { ascending: false })
            .order("id", { ascending: false })
            .range(from, to),
      }),
      fetchBoundedExportPages({
        cap: EXPORT_LIMITS.bio_contact_submissions,
        fetchPage: (from, to, wantCount) =>
          db
            .from("bio_contact_submissions")
            .select(
              "id, sender_name, sender_email, sender_company, inquiry_type, budget_range, message, status, created_at, updated_at",
              wantCount ? { count: "exact" } : undefined
            )
            .eq("workspace_id", ctx.workspaceId)
            .order("created_at", { ascending: false })
            .order("id", { ascending: false })
            .range(from, to),
      }),
      fetchBoundedExportPages({
        cap: EXPORT_LIMITS.automation_rules,
        fetchPage: (from, to, wantCount) =>
          db
            .from("automation_rules")
            .select(
              "id, name, status, trigger_type, post_scope, match_mode, conversa_match_mode, keywords, target_scope, is_enabled, created_at, updated_at",
              wantCount ? { count: "exact" } : undefined
            )
            .eq("workspace_id", ctx.workspaceId)
            .order("created_at", { ascending: false })
            .order("id", { ascending: false })
            .range(from, to),
      }),
      fetchBoundedExportPages({
        cap: EXPORT_LIMITS.instadm_tracked_links,
        fetchPage: (from, to, wantCount) =>
          db
            .from("instadm_tracked_links")
            .select(
              "id, rule_id, position, slug, label, destination_url, created_at",
              wantCount ? { count: "exact" } : undefined
            )
            .eq("workspace_id", ctx.workspaceId)
            .order("created_at", { ascending: false })
            .order("id", { ascending: false })
            .range(from, to),
      }),
      fetchBoundedExportPages({
        cap: EXPORT_LIMITS.instadm_rule_version_links,
        fetchPage: (from, to, wantCount) =>
          db
            .from("instadm_rule_version_links")
            .select(
              "id, rule_id, rule_version_id, position, slug, label, destination_url, is_active, created_at",
              wantCount ? { count: "exact" } : undefined
            )
            .eq("workspace_id", ctx.workspaceId)
            .order("created_at", { ascending: false })
            .order("id", { ascending: false })
            .range(from, to),
      }),
      fetchBoundedExportPages({
        cap: EXPORT_LIMITS.instadm_contacts,
        fetchPage: (from, to, wantCount) =>
          db
            .from("instadm_contacts")
            .select(
              "id, connection_id, username, display_name, is_follower, interaction_count, first_seen_at, last_seen_at",
              wantCount ? { count: "exact" } : undefined
            )
            .eq("workspace_id", ctx.workspaceId)
            .order("last_seen_at", { ascending: false })
            .order("id", { ascending: false })
            .range(from, to),
      }),
      fetchBoundedExportPages({
        cap: EXPORT_LIMITS.instadm_deliveries,
        fetchPage: (from, to, wantCount) =>
          db
            .from("instadm_deliveries")
            .select(
              "id, rule_id, rule_version_id, connection_id, trigger_kind, status, stage, matched_keyword, attempt_count, delivery_confirmation, reconciled_at, created_at, sent_at",
              wantCount ? { count: "exact" } : undefined
            )
            .eq("workspace_id", ctx.workspaceId)
            .order("created_at", { ascending: false })
            .order("id", { ascending: false })
            .range(from, to),
      }),
      fetchBoundedExportPages({
        cap: EXPORT_LIMITS.instagram_connections,
        fetchPage: (from, to, wantCount) =>
          db
            .from("instagram_connections")
            .select(
              "id, channel_type, provider_mode, login_product, ig_user_id, ig_username, display_name, account_type, granted_scopes, status, is_paused, webhook_subscribed, hourly_ceiling, connected_at, disconnected_at, created_at, updated_at",
              wantCount ? { count: "exact" } : undefined
            )
            .eq("workspace_id", ctx.workspaceId)
            .order("created_at", { ascending: false })
            .order("id", { ascending: false })
            .range(from, to),
      }),
      fetchBoundedExportPages({
        cap: EXPORT_LIMITS.instadm_rule_versions,
        fetchPage: (from, to, wantCount) =>
          db
            .from("instadm_rule_versions")
            .select(
              "id, rule_id, version_number, trigger_type, post_scope, media_ids, buffer_post_id, match_mode, keywords, whole_word, once_per_contact, response_config, created_at",
              wantCount ? { count: "exact" } : undefined
            )
            .eq("workspace_id", ctx.workspaceId)
            .order("created_at", { ascending: false })
            .order("id", { ascending: false })
            .range(from, to),
      }),
      fetchBoundedExportPages({
        cap: EXPORT_LIMITS.instadm_delivery_actions,
        fetchPage: (from, to, wantCount) =>
          db
            .from("instadm_delivery_actions")
            .select(
              "id, delivery_id, attempt_number, action_kind, action_state, depends_on_action_id, step_tag, outcome, http_status, provider_error_code, response_summary, created_at, completed_at",
              wantCount ? { count: "exact" } : undefined
            )
            .eq("workspace_id", ctx.workspaceId)
            .order("created_at", { ascending: false })
            .order("id", { ascending: false })
            .range(from, to),
      }),
      fetchBoundedExportPages({
        cap: EXPORT_LIMITS.instadm_link_clicks,
        fetchPage: (from, to, wantCount) =>
          db
            .from("instadm_link_clicks")
            .select(
              "id, link_id, version_link_id, delivery_id, action_id, click_attribution_kind, is_bot_suspected, clicked_at",
              wantCount ? { count: "exact" } : undefined
            )
            .eq("workspace_id", ctx.workspaceId)
            .order("clicked_at", { ascending: false })
            .order("id", { ascending: false })
            .range(from, to),
      }),
      fetchBoundedExportPages({
        cap: EXPORT_LIMITS.instadm_inbound_events,
        fetchPage: (from, to, wantCount) =>
          db
            .from("instadm_inbound_events")
            .select(
              "id, connection_id, channel_type, provider_mode, event_kind, external_event_id, correlation_id, signature_verified, status, ignore_reason, payload_summary, event_occurred_at, received_at, processed_at",
              wantCount ? { count: "exact" } : undefined
            )
            .eq("workspace_id", ctx.workspaceId)
            .order("received_at", { ascending: false })
            .order("id", { ascending: false })
            .range(from, to),
      }),
      fetchBoundedExportPages({
        cap: EXPORT_LIMITS.instadm_sandbox_messages,
        fetchPage: (from, to, wantCount) =>
          db
            .from("instadm_sandbox_messages")
            .select(
              "id, connection_id, direction, kind, recipient_username, conversation_id, message_text, buttons, metadata, created_at",
              wantCount ? { count: "exact" } : undefined
            )
            .eq("workspace_id", ctx.workspaceId)
            .order("created_at", { ascending: false })
            .order("id", { ascending: false })
            .range(from, to),
      }),
      fetchBoundedExportPages<RedactedManualMessageSendExportRow>({
        cap: EXPORT_LIMITS.instadm_manual_message_sends,
        fetchPage: async (from, to) => {
          const limit = to - from + 1;
          const { data, error } = await db.rpc("instadm_export_manual_message_sends", {
            p_workspace_id: ctx.workspaceId,
            p_limit: limit,
            p_offset: from,
          });
          if (error) {
            return { data: null, error: { code: error.code, message: error.message } };
          }
          const rec =
            data && typeof data === "object" && !Array.isArray(data)
              ? (data as Record<string, unknown>)
              : null;
          if (!rec || rec.ok !== true || !Array.isArray(rec.rows)) {
            return {
              data: null,
              error: { code: "INVALID_EXPORT_RESPONSE", message: "Manual message export failed." },
            };
          }
          const safeRows: RedactedManualMessageSendExportRow[] = [];
          for (const entry of rec.rows) {
            if (entry && typeof entry === "object" && !Array.isArray(entry)) {
              const redacted = redactManualMessageSendExportRow(entry as Record<string, unknown>);
              if (redacted) safeRows.push(redacted);
            }
          }
          const count =
            typeof rec.total_count === "number" && Number.isFinite(rec.total_count)
              ? rec.total_count
              : null;
          return { data: safeRows, error: null, count };
        },
      }),
      fetchBoundedExportPages({
        cap: EXPORT_LIMITS.instadm_audit_logs,
        fetchPage: (from, to, wantCount) =>
          db
            .from("instadm_audit_logs")
            .select(
              "id, actor_user_id, action, target_type, target_id, metadata, created_at",
              wantCount ? { count: "exact" } : undefined
            )
            .eq("workspace_id", ctx.workspaceId)
            .order("created_at", { ascending: false })
            .order("id", { ascending: false })
            .range(from, to),
      }),
      db
        .from("instadm_buffer_integrations")
        .select("workspace_id, organization_id, organization_name, last_synced_at, created_at")
        .eq("workspace_id", ctx.workspaceId)
        .maybeSingle(),
      fetchBoundedExportPages({
        cap: EXPORT_LIMITS.subscriptions,
        fetchPage: (from, to, wantCount) =>
          db
            .from("subscriptions")
            .select(
              "id, plan_id, module, billing_interval, status, current_period_start, current_period_end, cancel_at_period_end, created_at, updated_at",
              wantCount ? { count: "exact" } : undefined
            )
            .eq("workspace_id", ctx.workspaceId)
            .order("created_at", { ascending: false })
            .order("id", { ascending: false })
            .range(from, to),
      }),
      fetchBoundedExportPages({
        cap: EXPORT_LIMITS.payments,
        fetchPage: (from, to, wantCount) =>
          db
            .from("payments")
            .select(
              "id, subscription_id, currency, amount_minor, refunded_amount_minor, status, receipt_number, created_at",
              wantCount ? { count: "exact" } : undefined
            )
            .eq("workspace_id", ctx.workspaceId)
            .order("created_at", { ascending: false })
            .order("id", { ascending: false })
            .range(from, to),
      }),
      fetchBoundedExportPages({
        cap: EXPORT_LIMITS.checkout_sessions,
        fetchPage: (from, to, wantCount) =>
          db
            .from("checkout_sessions")
            .select(
              "id, plan_id, status, amount_minor, currency, created_at, completed_at",
              wantCount ? { count: "exact" } : undefined
            )
            .eq("workspace_id", ctx.workspaceId)
            .order("created_at", { ascending: false })
            .order("id", { ascending: false })
            .range(from, to),
      }),
      fetchBoundedExportPages({
        cap: EXPORT_LIMITS.data_requests,
        fetchPage: (from, to, wantCount) =>
          db
            .from("data_requests")
            .select(
              "id, request_type, status, requester_email, created_at, completed_at",
              wantCount ? { count: "exact" } : undefined
            )
            .eq("user_id", ctx.userId)
            .order("created_at", { ascending: false })
            .order("id", { ascending: false })
            .range(from, to),
      }),
      fetchBoundedExportPages({
        cap: EXPORT_LIMITS.instadm_notification_preferences,
        fetchPage: (from, to, wantCount) =>
          db
            .from("instadm_notification_preferences")
            .select(
              "id, workspace_id, user_id, locale, token_expiring_enabled, channel_disconnected_enabled, critical_failure_enabled, weekly_digest_enabled, updated_at",
              wantCount ? { count: "exact" } : undefined
            )
            .eq("workspace_id", ctx.workspaceId)
            .eq("user_id", ctx.userId)
            .order("updated_at", { ascending: false })
            .order("id", { ascending: false })
            .range(from, to),
      }),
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
      ["instadm_manual_message_sends", manualMessageSendsResult],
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

    const boundedResults: ReadonlyArray<readonly [ExportTableName, { data: unknown[]; truncated: boolean; totalCount: number | null }]> = [
      ["workspace_members", membershipsResult],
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
      ["instadm_manual_message_sends", manualMessageSendsResult],
      ["instadm_audit_logs", auditLogsResult],
      ["subscriptions", subscriptionsResult],
      ["payments", paymentsResult],
      ["checkout_sessions", checkoutSessionsResult],
      ["data_requests", dataRequestsResult],
      ["instadm_notification_preferences", notificationPreferencesResult],
    ];

    const truncatedTables = boundedResults
      .filter(([, res]) => res.truncated)
      .map(([name]) => name)
      .sort();

    const totalCounts = Object.fromEntries(
      boundedResults.map(([name, res]) => [name, res.totalCount])
    ) as Record<ExportTableName, number | null>;

    const profile = profileResult.data;
    const memberships = membershipsResult.data;
    const links = linksResult.data;
    const gallery = galleryResult.data;
    const collaborations = collaborationsResult.data;
    const blogPosts = blogPostsResult.data;
    const publishedVersions = publishedVersionsResult.data;
    const mediaAssets = mediaAssetsResult.data;
    const inquiries = inquiriesResult.data;
    const rules = rulesResult.data;
    const trackedLinks = trackedLinksResult.data;
    const ruleVersionLinks = ruleVersionLinksResult.data;
    const contacts = contactsResult.data;
    const deliveries = deliveriesResult.data;
    const connections = connectionsResult.data;
    const ruleVersions = ruleVersionsResult.data;
    const deliveryActions = deliveryActionsResult.data;
    const linkClicks = linkClicksResult.data;
    const inboundEvents = inboundEventsResult.data;
    const sandboxMessages = sandboxMessagesResult.data;
    const manualMessageSends = manualMessageSendsResult.data;
    const auditLogs = auditLogsResult.data;
    const subscriptions = subscriptionsResult.data;
    const payments = paymentsResult.data;
    const checkoutSessions = checkoutSessionsResult.data;
    const dataRequests = dataRequestsResult.data;
    const notificationPreferences = notificationPreferencesResult.data;

    const exportBundle = {
      export_version: "1.3",
      generated_at: new Date().toISOString(),
      export_meta: {
        workspace_id: ctx.workspaceId,
        scope: "selected_workspace_and_user_profile",
        page_size: POSTGREST_EXPORT_PAGE_SIZE,
        complete: truncatedTables.length === 0,
        truncated_tables: truncatedTables,
        limits: EXPORT_LIMITS,
        counts: {
          workspace_members: memberships.length,
          bio_links: links.length,
          bio_gallery_items: gallery.length,
          bio_collaborations: collaborations.length,
          bio_blog_posts: blogPosts.length,
          bio_published_versions: publishedVersions.length,
          media_assets: mediaAssets.length,
          bio_contact_submissions: inquiries.length,
          automation_rules: rules.length,
          instadm_tracked_links: trackedLinks.length,
          instadm_rule_version_links: ruleVersionLinks.length,
          instadm_contacts: contacts.length,
          instadm_deliveries: deliveries.length,
          instagram_connections: connections.length,
          instadm_rule_versions: ruleVersions.length,
          instadm_delivery_actions: deliveryActions.length,
          instadm_link_clicks: linkClicks.length,
          instadm_inbound_events: inboundEvents.length,
          instadm_sandbox_messages: sandboxMessages.length,
          instadm_manual_message_sends: manualMessageSends.length,
          instadm_audit_logs: auditLogs.length,
          subscriptions: subscriptions.length,
          payments: payments.length,
          checkout_sessions: checkoutSessions.length,
          data_requests: dataRequests.length,
          instadm_notification_preferences: notificationPreferences.length,
        },
        total_counts: totalCounts,
      },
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
        memberships,
      },
      bio_studio: {
        profile: bioProfileResult.data || null,
        links,
        gallery,
        collaborations,
        blog_posts: blogPosts,
        published_versions: publishedVersions,
        media_assets: mediaAssets,
        inquiries,
      },
      automation: {
        connections,
        rules,
        rule_versions: ruleVersions,
        tracked_links: trackedLinks,
        rule_version_links: ruleVersionLinks,
        contacts,
        deliveries,
        delivery_actions: deliveryActions,
        link_clicks: linkClicks,
        inbound_events: inboundEvents,
        sandbox_messages: sandboxMessages,
        manual_message_sends: manualMessageSends,
        audit_logs: auditLogs,
        buffer_integration: bufferIntegrationResult.data || null,
        notification_preferences: notificationPreferences,
      },
      billing: {
        subscriptions,
        payments,
        checkout_sessions: checkoutSessions,
      },
      privacy_requests: dataRequests,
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
