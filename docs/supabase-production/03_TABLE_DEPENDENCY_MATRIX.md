# 03 — Table Dependency Matrix & Tenant Hierarchy

Verified against foreign-key `Relationships` declared in `src/types/database.types.ts` and schema constraints.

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
| `bio_published_versions` | `bio_profiles(id)`, `workspaces(id)` | Stores immutable versioned JSON snapshots referenced by `bio_profiles.current_published_version_id` |
| `bio_publication_requests` | `workspaces(id)` | Idempotency tracking per `workspace_id` |
| `bio_links` | `bio_profiles(id, workspace_id)` | Composite FK guarantees links cannot bridge workspaces |
| `bio_gallery_items` | `bio_profiles(id, workspace_id)`, `media_assets(id, workspace_id)` | Composite FKs enforce tenant consistency between gallery cards and Cloudinary metadata |
| `bio_blog_posts` | `bio_profiles(id, workspace_id)`, `media_assets(id, workspace_id)` | Composite FKs enforce tenant isolation for blog cover images |
| `bio_collaborations` | `bio_profiles(id, workspace_id)`, `media_assets(id, workspace_id)` | Composite FKs enforce tenant isolation for brand logos |
| `bio_contact_submissions` | `bio_profiles(id, workspace_id)`, `workspaces(id)` | Scoped to target workspace & published Bio profile |
| `media_assets` | `workspaces(id)`, `user_profiles(id)` | Tenant-scoped Cloudinary ledger (`uploaded_by -> user_profiles.id`) |
| `media_upload_intents` | `workspaces(id)`, `user_profiles(id)` | Short-lived signed upload reservation rows |
| `analytics_events` | `workspaces(id)`, `bio_profiles(id)` | Indexed by `(workspace_id, created_at)` and `bio_profile_id` |
| `subscriptions` | `workspaces(id)`, `billing_plans(id, version)` | Binds workspace term to immutable versioned plan row |
| `payments` | `workspaces(id)`, `subscriptions(id)` | Tracks Razorpay payment capture & refund totals |
| `refund_events` | `payments(id)`, `workspaces(id)` | Tracks idempotent refunds per payment & workspace |
| `coupon_codes` | `promotions(id)`, `coupon_code_batches(id)` | Batch/campaign linkage for code generation |
| `coupon_redemptions` | `promotions(id)`, `coupon_codes(id)`, `billing_plans(id, version)`, `subscriptions(id)`, `workspaces(id)`, `user_profiles(id)` | Multi-parent financial & discount audit trail |
| `checkout_sessions` | `workspaces(id)`, `user_profiles(id)`, `billing_plans(id, version)`, `coupon_redemptions(id)` | Tracks checkout intent & discount reservation |
| `admin_role_permissions` | `admin_role_definitions(id)`, `admin_permission_definitions(id)` | Static RBAC join table |
| `admin_user_roles` | `user_profiles(id)`, `admin_role_definitions(id)` | Operator assignment (`super_admin`) |
| `admin_sessions` | `user_profiles(id)`, `admin_role_definitions(id)` | Active admin console sessions (`ip_hash`, `user_agent_hash`, `last_seen_at`) |
| `moderation_cases` | `workspaces(id)`, `user_profiles(id)` | Safety review cases & reviewer reference |
| `moderation_appeals` | `moderation_cases(id)`, `workspaces(id)`, `user_profiles(id)` | Creator appeal workflow linked to case + reviewer |
| `support_tickets` & `support_messages` | `workspaces(id)`, `user_profiles(id)`, `support_tickets(id)` | Creator support threads |
| `legacy_automation_rules_v0` & `dm_logs` | `instagram_accounts(id)`, `legacy_automation_rules_v0(id)` | Frozen v0 Instagram hierarchy |
| `page_tabs`, `page_blocks`, `page_events` | `creator_pages(id)` | Legacy v0 Link-in-Bio hierarchy |

---

## 3. Cyclic & Deferred FK Considerations

1. **`bio_profiles` ↔ `bio_published_versions`:** `bio_profiles.current_published_version_id` references `bio_published_versions(id, bio_profile_id)` while `bio_published_versions.bio_profile_id` references `bio_profiles(id)`. Publishing inserts a `bio_published_versions` row inside `publish_bio_snapshot` before updating `bio_profiles.current_published_version_id`.
2. **Deletion Order:** Reconciling or deleting a workspace requires respecting composite child FKs (`bio_links`, `bio_gallery_items`, `bio_blog_posts`, `bio_collaborations`) and financial audit constraints (`payments`, `refund_events`, `coupon_redemptions`). Account closure flows record a DPDP `account.erasure_request` in `security_events` and revoke tokens rather than destructively cascading ledger tables inline.
