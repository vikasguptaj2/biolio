# 18 — Indexes & Query Performance Tuning (`S19`)

---

## 1. Duplicate Index Elimination

- **Dropped:** `DROP INDEX IF EXISTS public.idx_analytics_events_workspace_time;`
- **Retained:** `idx_analytics_events_workspace_created` on `public.analytics_events` (clears the live `duplicate_index` Supabase advisor warning).

---

## 2. Added Covering FK & Hot-Path Indexes (`20261203153000`)

To resolve priority foreign-key lookup warnings on active Biolio Bio, Media, Billing, Support, Moderation, and Admin tables without bloating write paths, `20` targeted/partial B-tree indexes were added:

| Index Name | Table & Definition |
| :--- | :--- |
| `idx_bio_profiles_avatar_media` | `public.bio_profiles (avatar_media_id, workspace_id) WHERE avatar_media_id IS NOT NULL` |
| `idx_bio_profiles_cover_media` | `public.bio_profiles (cover_media_id, workspace_id) WHERE cover_media_id IS NOT NULL` |
| `idx_bio_profiles_template` | `public.bio_profiles (template_id)` |
| `idx_bio_profiles_published_version` | `public.bio_profiles (current_published_version_id, id) WHERE current_published_version_id IS NOT NULL` |
| `idx_bio_gallery_media_asset` | `public.bio_gallery_items (media_asset_id, workspace_id) WHERE media_asset_id IS NOT NULL` |
| `idx_bio_blog_cover_media` | `public.bio_blog_posts (cover_media_id, workspace_id) WHERE cover_media_id IS NOT NULL` |
| `idx_bio_collaborations_logo_media` | `public.bio_collaborations (logo_media_id, workspace_id) WHERE logo_media_id IS NOT NULL` |
| `idx_analytics_events_bio_profile` | `public.analytics_events (bio_profile_id) WHERE bio_profile_id IS NOT NULL` |
| `idx_payments_subscription_id` | `public.payments (subscription_id) WHERE subscription_id IS NOT NULL` |
| `idx_refund_events_workspace_id` | `public.refund_events (workspace_id) WHERE workspace_id IS NOT NULL` |
| `idx_checkout_sessions_user_id` | `public.checkout_sessions (user_id)` |
| `idx_checkout_sessions_coupon_redemption` | `public.checkout_sessions (coupon_redemption_id) WHERE coupon_redemption_id IS NOT NULL` |
| `idx_coupon_redemptions_code_id` | `public.coupon_redemptions (coupon_code_id)` |
| `idx_coupon_redemptions_promotion_id` | `public.coupon_redemptions (promotion_id)` |
| `idx_coupon_redemptions_subscription_id` | `public.coupon_redemptions (subscription_id) WHERE subscription_id IS NOT NULL` |
| `idx_media_assets_uploaded_by` | `public.media_assets (uploaded_by) WHERE uploaded_by IS NOT NULL` |
| `idx_support_messages_ticket_id` | `public.support_messages (ticket_id, created_at)` |
| `idx_moderation_cases_workspace_id` | `public.moderation_cases (workspace_id)` |
| `idx_moderation_appeals_case_id` | `public.moderation_appeals (case_id)` |
| `idx_admin_audit_logs_actor_user` | `public.admin_audit_logs (actor_user_id) WHERE actor_user_id IS NOT NULL` |

---

## 3. Cold & Frozen Table Deferrals

The baseline advisor reported `66` `unindexed_foreign_keys` `INFO` findings across the entire schema, many sitting on frozen Instagram automation tables (`automation_executions`, `automation_attempts`, `instagram_connections`, `private_integrations.job_queue`) or `0`-row operational tables. Remaining cold FK indexes on paused features are deferred until those subsystems unfreeze so active writes remain fast and index maintenance overhead stays low.
