# 17 — Row-Level Security (RLS) & Database Privilege Architecture (`S18`)

Biolio pairs PostgreSQL object/column `GRANT` restrictions with strict RLS policies across all `62` base tables (`59` public, `2` `private_integrations`, plus `1` view `current_public_bio_sites`).

---

## 1. Privilege Model (`GRANT`s + RLS)

- **`anon`:** Zero write privileges (`INSERT`/`UPDATE`/`DELETE` revoked). Table `SELECT` only on non-PII catalog/configuration tables (`billing_plans`, `bio_templates`, `platform_settings`, `reserved_handles`). In `20261204150000`, residual column `SELECT` grants on `public.bio_profiles` and `public.bio_blog_posts` (which have zero `anon` RLS policies) are cleanly revoked; unauthenticated visitor views read strictly through `public.public_get_bio`, `public.public_list_bio_pages`, and `public.public_bio_link`.
- **`authenticated`:**
  - Column-restricted `UPDATE` on `user_profiles (full_name, avatar_url)`, `workspaces (name, creator_role)`, and `bio_contact_submissions (status)`.
  - **Hardened `INSERT` column grants (`20261204150000`):** Revokes direct `INSERT` onto privileged workflow columns (`status`, `approved_by`, `completed_at`, `completion_summary`, `legal_hold_reason`, `resolved_by`, `resolved_at`, `resolution_notes`, `assigned_admin_id`, `sla_due_at`), scoping `authenticated` `INSERT` grants strictly to requester-supplied fields on `data_requests`, `moderation_appeals`, and `support_tickets`.
  - Tenant-scoped Bio/Automation CRUD guarded by `(SELECT auth.uid())`, `public.is_active_workspace_member(workspace_id)`, and `public.can_edit_workspace(workspace_id)`.
- **`service_role`:** Full access reserved exclusively for Next.js server routes (`createAdminClient`) behind session, permission, origin, webhook HMAC, or `CRON_SECRET` gates.

---

## 2. Phase 01 RLS & Privilege Hardening (`20261203153000`, `20261204150000`, `20261204180000`)

1. **Module Entitlement Predicate Hardening (`20261204180000`):**
   - Converted `public.is_module_unlocked(uuid, text)` from `SECURITY DEFINER` to `SECURITY INVOKER` so caller privileges (`authenticated` vs `service_role`) cannot be bypassed via function-owner `current_user = 'postgres'`, while still enforcing `is_active_workspace_member(p_workspace_id)` + RLS and reducing `authenticated` `SECURITY DEFINER` advisor exposure by `1`.
2. **Consolidated Multiple Permissive Policies (`20261203153000`):**
   - Dropped duplicate `"Users can read own profile"` and `"Users can update own non-privileged profile"` on `public.user_profiles`; consolidated into `"users_read_own_or_admin_profile"` (`(SELECT auth.uid())`) and unified update policy.
   - Consolidated `public.reserved_handles` policies (`public_read_reserved_handles` `SELECT` for `anon, authenticated`; `admin_insert/update/delete_reserved_handles` for `authenticated`).
2. **Legacy v0 Instagram Policies Scoped `TO authenticated` + `WITH CHECK` (`20261203153000` & `20261204150000`):**
   - `20261203153000` replaced uncached `auth.uid()` with `(SELECT auth.uid())` (`auth_rls_initplan`).
   - `20261204150000` additionally recreates all `12` policies on `public.instagram_accounts`, `public.legacy_automation_rules_v0`, and `public.dm_logs` explicitly `TO authenticated` (instead of `PUBLIC`) and adds explicit `WITH CHECK` clauses on all `UPDATE` policies.
3. **Explicit Deny-All Client Policies on `8` Service-Only Tables (`20261203153000`):**
   - Added `CREATE POLICY deny_all_client_access ... FOR ALL TO anon, authenticated USING (false) WITH CHECK (false)` on:
     - `public.admin_login_attempts`
     - `public.admin_mfa_factors`
     - `public.admin_sessions`
     - `public.bio_publication_requests`
     - `public.handle_history`
     - `public.media_upload_intents`
     - `private_integrations.instagram_credentials`
     - `private_integrations.job_queue`
4. **Token Generator & Legacy Helper Privilege Hardening (`20261204150000` & `20261204180000`):**
   - Revoked `PUBLIC` and `anon` `EXECUTE` on `public.gen_opaque_token(integer)`, keeping `authenticated` and `service_role` only.
   - Revoked `service_role` and client `EXECUTE` on legacy `private_integrations.bootstrap_first_super_admin(uuid, text)` and dropped unrevoked `008` helper `public.apply_workspace_plan_entitlements(uuid, text, text, text)`.

---

## 3. Documented Intentional Advisor Exceptions

| Advisor Finding | Status & Rationale |
| :--- | :--- |
| `extension_in_public` (`citext`) | Relocating `citext` post-creation risks breaking live column types on `user_profiles` and `bio_profiles`; retained safely in `public` |
| `anon_security_definer_function_executable` (`4` RPCs) | `public_get_bio`, `public_list_bio_handles`, `public_list_bio_pages`, and `check_creator_handle` (`search_path=""`) intentionally serve public portfolio pages and handle availability without exposing user/admin PII |
| `auth_leaked_password_protection` (`WARN`) | Supabase Auth Dashboard toggle — tracked in [21_SUPABASE_DASHBOARD_CHECKLIST.md](file:///C:/Users/vikas/AI-Product-OS/Projects/Biolio/web/docs/supabase-production/21_SUPABASE_DASHBOARD_CHECKLIST.md) for founder enablement |
