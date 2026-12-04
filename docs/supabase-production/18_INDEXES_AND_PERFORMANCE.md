# 18 — Indexes & Query Performance Tuning (`S19`)

---

## 1. Duplicate Index Elimination (`20261203153000`)

- **Dropped:** `DROP INDEX IF EXISTS public.idx_analytics_events_workspace_time;`
- **Retained:** `idx_analytics_events_workspace_created` on `public.analytics_events` (eliminates duplicate write overhead and clears the `duplicate_index` Supabase advisor warning).

---

## 2. Foreign-Key Coverage Progression (`66` -> `46` -> `7`)

1. **`20261203153000` (`20` hot-path/partial B-tree indexes added; reduced advisor backlog `66` -> `46`):**
   - Covers `bio_profiles` (`avatar_media_id`, `cover_media_id`, `template_id`, `current_published_version_id`), `bio_gallery_items (media_asset_id, workspace_id)`, `bio_blog_posts (cover_media_id, workspace_id)`, `bio_collaborations (logo_media_id, workspace_id)`, `analytics_events (bio_profile_id)`, `payments (subscription_id)`, `refund_events (workspace_id)`, `checkout_sessions (user_id, coupon_redemption_id)`, `coupon_redemptions (coupon_code_id, promotion_id, subscription_id)`, `media_assets (uploaded_by)`, `support_messages (ticket_id, created_at)`, `moderation_cases (workspace_id)`, `moderation_appeals (case_id)`, and `admin_audit_logs (actor_user_id)`.
2. **`20261204150000` (`39` `idx_fk_*` indexes added; reduces remaining `46` down to `7` deferred frozen FKs):**
   - Covers all remaining active Bio Studio, Analytics, Account/Security, Admin RBAC, Moderation, Support, Configuration, Billing, and Coupon foreign keys:
     - **Bio Studio & Handle:** `idx_fk_bio_links_profile_workspace`, `idx_fk_bio_gallery_profile_workspace`, `idx_fk_bio_blog_posts_profile_workspace`, `idx_fk_bio_collaborations_profile_workspace`, `idx_fk_bio_contact_submissions_profile_workspace`, `idx_fk_bio_published_versions_profile_workspace`, `idx_fk_bio_published_versions_published_by`, `idx_fk_handle_history_workspace`, `idx_fk_media_upload_intents_actor`.
     - **Analytics & Config:** `idx_fk_analytics_daily_agg_bio_profile`, `idx_fk_analytics_events_automation_rule`, `idx_fk_feature_flags_updated_by`, `idx_fk_platform_settings_updated_by`, `idx_fk_security_events_actor_user`.
     - **Admin RBAC & Ops:** `idx_fk_admin_role_permissions_perm`, `idx_fk_admin_sessions_role`, `idx_fk_admin_user_roles_assigned_by`, `idx_fk_admin_user_roles_role`, `idx_fk_data_requests_approved_by`, `idx_fk_data_requests_user_id`, `idx_fk_data_requests_workspace_id`, `idx_fk_moderation_appeals_resolved_by`, `idx_fk_moderation_appeals_submitted_by`, `idx_fk_moderation_appeals_workspace`, `idx_fk_moderation_cases_reviewed_by`, `idx_fk_support_messages_sender`, `idx_fk_support_tickets_assigned_admin`, `idx_fk_support_tickets_requester`.
     - **Billing, Refunds & Coupons:** `idx_fk_promotions_created_by`, `idx_fk_provider_events_workspace`, `idx_fk_refund_events_initiated_by`, `idx_fk_subscriptions_plan`, `idx_fk_coupon_code_batches_created_by`, `idx_fk_coupon_code_batches_last_exported_by`, `idx_fk_coupon_code_batches_promotion`, `idx_fk_coupon_codes_assigned_workspace`, `idx_fk_coupon_codes_batch`, `idx_fk_coupon_redemptions_plan`, `idx_fk_coupon_redemptions_redeemed_by`.

---

## 3. Deferred Frozen Subsystem FKs (`7`) & `unused_index` Telemetry (`65`)

- **Remaining `7` Deferred FK Constraints (intentionally untouched while IG Automation is paused):**
  1. `private_integrations.job_queue.job_queue_workspace_id_fkey`
  2. `public.automation_attempts.automation_attempts_execution_id_workspace_id_fkey`
  3. `public.automation_executions.automation_executions_instagram_connection_id_workspace_id_fkey`
  4. `public.automation_executions.automation_executions_rule_id_workspace_id_fkey`
  5. `public.automation_executions.automation_executions_webhook_event_id_fkey`
  6. `public.automation_rules.automation_rules_instagram_connection_id_workspace_id_fkey`
  7. `public.instagram_webhook_events.instagram_webhook_events_instagram_connection_id_fkey`
- **`unused_index` Advisor Note (`65` findings on live `ainjrwbmsndsypbblqqo`):**
  - Low-traffic pilot stats (`pg_stat_user_indexes.idx_scan = 0` after recent creation / zero-row tables) flag active B-tree/GIN indexes (`bio_blog_posts_fts`, `admin_sessions`, `analytics_events`, `payments`, `support_tickets`, plus legacy/paused automation indexes).
  - Active Bio/Admin/Analytics/Billing indexes MUST be retained; legacy v0 table indexes (`creator_pages*`, `page_*`, `instagram_accounts`, `legacy_automation_rules_v0`, `dm_logs`) only become candidates for cleanup during future legacy table retirement after founder sign-off.
