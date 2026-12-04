# 03 — Table Dependency Matrix & Tenant Hierarchy (`S01`)

Verified against foreign-key `Relationships` declared in [src/types/database.types.ts](file:///C:/Users/vikas/AI-Product-OS/Projects/Biolio/web/src/types/database.types.ts) and live schema constraints on `ainjrwbmsndsypbblqqo`.

---

## 1. Core Tenant Hierarchy (`auth.users` → `workspaces`)

1. **Level 0 (Identity Root):**
   - `auth.users` → `public.user_profiles(id)`
2. **Level 1 (Tenant Root):**
   - `user_profiles(id)` → `public.workspaces(owner_id)`
3. **Level 2 (Membership & Entitlements):**
   - `workspaces(id)` + `user_profiles(id)` → `public.workspace_members`
   - `workspaces(id)` → `public.workspace_entitlements` (1:1 per workspace)
   - `workspaces(id)` → `public.handle_history`, `public.data_requests`

---

## 2. Domain Dependency Matrix

| Child Table | Referenced Parent(s) | Key Constraint / Composite Integrity |
| :--- | :--- | :--- |
| `bio_profiles` | `workspaces(id)`, `bio_templates(id)`, `media_assets(id, workspace_id)`, `bio_published_versions(id, bio_profile_id)` | Enforces 1:1 `bio_profiles.workspace_id`; composite avatar/cover FKs prevent cross-tenant media attachment; mutual FK to active published snapshot |
| `bio_published_versions` | `bio_profiles(id, workspace_id)`, `user_profiles(id)` | Stores immutable versioned JSON (`snapshot_payload`) referenced by `bio_profiles.current_published_version_id` |
| `bio_publication_requests` | `workspaces(id)` | Idempotency tracking per `workspace_id` |
| `bio_links` | `bio_profiles(id, workspace_id)` | Composite FK guarantees links cannot bridge workspaces |
| `bio_gallery_items` | `bio_profiles(id, workspace_id)`, `media_assets(id, workspace_id)` | Composite FKs enforce tenant consistency between gallery cards and Cloudinary metadata |
| `bio_blog_posts` | `bio_profiles(id, workspace_id)`, `media_assets(id, workspace_id)` | Composite FKs enforce tenant isolation for blog cover images |
| `bio_collaborations` | `bio_profiles(id, workspace_id)`, `media_assets(id, workspace_id)` | Composite FKs enforce tenant isolation for brand logos |
| `bio_contact_submissions` | `bio_profiles(id, workspace_id)`, `workspaces(id)` | Scoped to target workspace & published Bio profile |
| `media_assets` | `workspaces(id)`, `user_profiles(id)` | Tenant-scoped Cloudinary ledger (`uploaded_by -> user_profiles.id`) |
| `media_upload_intents` | `workspaces(id)`, `user_profiles(id)` | Short-lived signed upload reservation rows (`actor_id -> user_profiles.id`) |
| `analytics_events` | `workspaces(id)`, `bio_profiles(id)` | Indexed by `(workspace_id, created_at)`, `bio_profile_id`, `retention_expires_at`, and `automation_rule_id` |
| `analytics_daily_aggregates` | `workspaces(id)`, `bio_profiles(id)` | Pre-aggregated counts scoped by workspace & Bio profile |
| `subscriptions` | `workspaces(id)`, `billing_plans(id, version)` | Binds workspace term to immutable versioned plan row |
| `payments` | `workspaces(id)`, `subscriptions(id)` | Tracks Razorpay payment capture & refund totals |
| `refund_events` | `payments(id)`, `workspaces(id)`, `user_profiles(id)` | Tracks idempotent refunds per payment, workspace, and initiating operator |
| `coupon_codes` | `promotions(id)`, `coupon_code_batches(id)`, `workspaces(id)` | Batch/campaign linkage and optional workspace assignment |
| `coupon_redemptions` | `promotions(id)`, `coupon_codes(id)`, `billing_plans(id, version)`, `subscriptions(id)`, `workspaces(id)`, `user_profiles(id)` | Multi-parent financial & discount audit trail |
| `checkout_sessions` | `workspaces(id)`, `user_profiles(id)`, `billing_plans(id, version)`, `coupon_redemptions(id)` | Tracks checkout intent & discount reservation |
| `admin_role_permissions` | `admin_role_definitions(id)`, `admin_permission_definitions(id)` | Static RBAC join table |
| `admin_user_roles` | `user_profiles(id)`, `admin_role_definitions(id)` | Operator assignment (`super_admin`) |
| `admin_sessions` | `user_profiles(id)`, `admin_role_definitions(id)` | Active admin console sessions (`ip_hash`, `user_agent_hash`, `last_seen_at`) |
| `moderation_cases` | `workspaces(id)`, `user_profiles(id)` | Safety review cases & reviewer reference |
| `moderation_appeals` | `moderation_cases(id)`, `workspaces(id)`, `user_profiles(id)` | Creator appeal workflow linked to case + submitter/resolver |
| `support_tickets` & `support_messages` | `workspaces(id)`, `user_profiles(id)`, `support_tickets(id)` | Creator support threads (`requester_user_id`, `assigned_admin_id`, `sender_user_id`) |
| `legacy_automation_rules_v0` & `dm_logs` | `instagram_accounts(id)`, `legacy_automation_rules_v0(id)` | Frozen v0 Instagram hierarchy |
| `page_tabs`, `page_blocks`, `page_events`, `contact_messages` | `creator_pages(id)` | Legacy v0 Link-in-Bio hierarchy |

---

## 3. Application-to-Database Call Dependency Map (`S01`)

- **Public Reads & Analytics (`[handle]` routes, `sitemap.ts`, `proxy.ts`):** `createPublicClient()` → `public_get_bio` / `public_list_bio_pages` → `current_public_bio_sites` view (`bio_profiles` + `workspaces` + `user_profiles` + `bio_published_versions`) & `handle_history`; async analytics writes → `createAdminClient()` → `analytics_events`.
- **Contact Intake & Link Redirect (`/api/bio/contact`, `/r/[token]`):** `createAdminClient()` → `feature_flags` (`feature.public_contact_inquiries`) → `submit_bio_inquiry` / `public_bio_link` → `bio_contact_submissions` / `bio_links` → `after(() => recordAnalyticsEvent)`.
- **Creator Studio, Upload & Account Rights (`/dashboard/*`, `/api/bio/*`, `/api/media/*`, `/api/account/*`):** `requireWorkspaceAccess` (`createClient()` auth JWT + `createAdminClient()` `workspace_members` `.limit(2)` + `workspaces` + `workspace_entitlements`) → `save_bio_studio` / `change_bio_publication` / `reserve_media_upload` / `get_bio_analytics` / `delete_instagram_credentials`.
- **Single Super Admin Console (`/admin/*`, `/api/admin/*`):** `verifyAdminCredentials` (`ADMIN_EMAIL` + `ADMIN_PASSWORD_HASH`) / `getVerifiedAdminSession` (`admin_sessions`) → `consume_rate_limit` + `admin_login_attempts` → `admin_*` RPCs (`service_role`) → `admin_audit_logs`.

---

## 4. Cyclic & Deletion Ordering Considerations

1. **`bio_profiles` ↔ `bio_published_versions`:** `bio_profiles.current_published_version_id` references `bio_published_versions(id, bio_profile_id)` while `bio_published_versions.bio_profile_id` references `bio_profiles(id)`. Publishing inserts a `bio_published_versions` row inside `publish_bio_snapshot` before updating `bio_profiles.current_published_version_id`.
2. **DPDP Account Closure (`POST /api/account/delete`):** Instead of issuing destructive `auth.users` cascades that would corrupt financial/audit foreign keys (`payments`, `refund_events`, `coupon_redemptions`, `admin_audit_logs`), erasure records a mandatory `account.erasure_request` in `security_events`, purges IG tokens via `delete_instagram_credentials`, marks `instagram_connections` disconnected, clears `bio_profiles` (`is_published = false`, `current_published_version_id = null`, nullifies draft PII), closes `workspaces` (`closed_anonymized`), anonymizes `user_profiles.email` (`deleted-<uuid>@deleted.biolio.invalid`), and bans/anonymizes the Auth user.
