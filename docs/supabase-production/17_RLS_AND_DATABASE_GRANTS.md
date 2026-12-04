# 17 — Row-Level Security (RLS) & Database Privilege Architecture (`S18`)

Biolio pairs PostgreSQL object/column `GRANT` restrictions with strict RLS policies across all `62` base tables.

---

## 1. Privilege Model (`GRANT`s + RLS)

Baseline configured in `004_v6_grants_and_complete_rls_policies.sql` and reconciled in `20261203153000_phase01_reconcile_and_hardening.sql`:
- **`anon`:** Zero table writes; read-only column grants only on public Bio publication projections (`bio_profiles`, `bio_published_versions`, `bio_templates`, `bio_links`, `bio_gallery_items`, `bio_collaborations`, `bio_blog_posts`) plus `reserved_handles` (`public_read_reserved_handles`), complemented by `public_get_bio` / `public_list_bio_*` RPCs.
- **`authenticated`:** Column-level updates on `user_profiles (full_name, avatar_url)`, `workspaces (name, creator_role)`, and `bio_contact_submissions (status)`; tenant-scoped CRUD on Bio/Automation workspace tables filtered via `public.can_edit_workspace(workspace_id)` and `public.is_active_workspace_member(workspace_id)`.
- **`service_role`:** Full access reserved exclusively for Next.js server routes (`createAdminClient`) after explicit authentication, authorization, signature verification, or cron secret verification.

---

## 2. Phase 01 RLS Advisor Remediations (`20261203153000`)

1. **Consolidated Multiple Permissive Policies:**
   - Dropped duplicate `"Users can read own profile"` and `"Users can update own non-privileged profile"` on `public.user_profiles`; consolidated into `"users_read_own_or_admin_profile"` (`(SELECT auth.uid())`) and unified update policy.
   - Consolidated `public.reserved_handles` permissive policies (`admin_manage_reserved_handles`, `public_read_reserved_handles`).
2. **Eliminated Uncached `auth.uid()` Calls (`auth_rls_initplan`):**
   - Replaced per-row `auth.uid()` evaluation with initplan-cached `(SELECT auth.uid())` across legacy v0 Instagram tables (`instagram_accounts`, `legacy_automation_rules_v0`, `dm_logs`) while preserving the freeze on IG logic.
3. **Explicit Deny-All Client Policies on `8` Service-Only Tables:**
   - Added `CREATE POLICY deny_all_client_access ... FOR ALL TO anon, authenticated USING (false) WITH CHECK (false)` on:
     - `public.admin_login_attempts`
     - `public.admin_mfa_factors`
     - `public.admin_sessions`
     - `public.bio_publication_requests`
     - `public.handle_history`
     - `public.media_upload_intents`
     - `private_integrations.instagram_credentials`
     - `private_integrations.job_queue`

---

## 3. Documented Intentional Advisor Exceptions

| Advisor Finding | Status & Rationale |
| :--- | :--- |
| `extension_in_public` (`citext`) | Relocating `citext` post-creation risks breaking live column types on `user_profiles` and `bio_profiles`; retained safely in `public` |
| `anon_security_definer_function_executable` (`4` RPCs) | `public_get_bio`, `public_list_bio_handles`, `public_list_bio_pages`, and `check_creator_handle` intentionally serve unauthenticated portfolio views and handle availability without exposing user/admin PII |
| `auth_leaked_password_protection` (`WARN`) | Platform Auth Dashboard setting — tracked in [21](file:///C:/Users/vikas/AI-Product-OS/Projects/Biolio/web/docs/supabase-production/21_SUPABASE_DASHBOARD_CHECKLIST.md) for founder toggle |
