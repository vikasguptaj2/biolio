# 23 — Phase 01 Changelog & Regression Risks

---

## 1. Change Inventory

### Database, Config & SQL Tests (`20261203153000`, `20261204150000`, `20261204180000`)
- **`supabase/migrations/20261203153000_phase01_reconcile_and_hardening.sql` (live out-of-band):** S08, S16, S17, S18, S19 reconciliation (`last_seen_at`, `free_default`, initial `project_workspace_entitlements`, `admin_get_health_snapshot`, `upsert/get/delete_instagram_credentials`, `feature_flags`, `reserved_handles`, legacy overload drops, `deny_all_client_access` on `8` tables, `20` indexes).
- **`supabase/migrations/20261204150000_phase01_final_hardening.sql` (live out-of-band):** Aligns `admin_manage_role` (`mfa_enforced = false`), `workspace_entitlements` column defaults (`ig_state = 'locked'`, quota `0`), `bio_links_url_check` (`https://`/`mailto:`/`tel:` without control chars), IG v0 RLS `TO authenticated` + `WITH CHECK`, revokes unused `anon` column grants on `bio_profiles`/`bio_blog_posts`, narrows `authenticated` `INSERT` columns on `data_requests`/`moderation_appeals`/`support_tickets`, revokes `gen_opaque_token` from `PUBLIC`/`anon`, and creates `39` active `idx_fk_*` indexes.
- **`supabase/migrations/20261204180000_phase01_closure_hardening.sql` (new closure migration — pending cutover):**
  - Converts `public.is_module_unlocked(uuid, text)` to `SECURITY INVOKER` with safe caller/JWT check (eliminates owner `current_user = 'postgres'` bypass & `authenticated` `SECURITY DEFINER` exposure).
  - Enforces Single Super Admin structurally (`uidx_admin_user_roles_single_active`, `admin_user_roles_single_super_admin_only`, `pg_advisory_xact_lock` + second-user rejection in `admin_bootstrap_super_admin`, `0A000` assign block in `admin_manage_role`, revokes `service_role` on `private_integrations.bootstrap_first_super_admin`).
  - Seeds `feature.instagram_automation_enabled = false`, hardens `project_workspace_entitlements` & `expire_due_bio_subscriptions` against unlocking paused IG Auto DM, marks `instagram_automation`/`bundle` plans `is_active_for_sale = false`, and drops unrevoked `008` helper `apply_workspace_plan_entitlements`.
- **SQL & JS Tests Updated:**
  - `supabase/tests/phase01_reconcile_checks.sql` (fixed scalar `get_instagram_credentials`, added 5-role `is_module_unlocked`, single-admin, pilot-lock, and `"revoked"` enum tests).
  - `supabase/tests/phase4_rls_isolation.sql` (replaced live-DB workspace assumption with self-contained synthetic Owner A / Owner B seeding + cross-tenant `is_module_unlocked` check).
  - `tests/phase01-hardening.test.mjs` (added closure migration assertions, Task 01 TS fixes, and runtime tests for `executeAccountErasure` legal hold, partial-failure resume, and idempotent replay).

### Application Fixes (`1e837d68` + Closure Delta)
- **TypeScript Build Fixes:** Fixed `app/api/account/delete/route.ts` (`status: "revoked"`), `lib/server/admin/http.ts` (`overrideStatus` type narrowing in `adminRpcErrorResponse`), `lib/admin-auth.ts` (`ADMIN_STEP_UP_TTL_MS` export & recovery guard).
- **Resumable Account Closure (`lib/server/account/erase.ts` + `app/api/account/delete/route.ts`):** Tracks `data_requests` (`processing -> completed`), rejects active `legal_hold` (`409`), pauses `automation_rules`, revokes `instagram_connections`, unpublishes `bio_profiles`, closes `workspaces` (`closed_anonymized`), bans Supabase Auth (`updateUserById`), terminates global sessions (`signOut({ scope: 'global' })`), supports idempotent retry resumption after partial failure, and preserves required financial/audit records cleanly.
- **Pilot Defense-in-Depth (`lib/server/entitlements/guard.ts`):** Enforces `CREATOR_PILOT.automationPaused` alongside `evaluated.isAutomationProductLocked`.

---

## 2. Regression Risks & Mitigations

| Risk Area | Failure Mode | Mitigation / Check |
| :--- | :--- | :--- |
| **`is_module_unlocked` `SECURITY INVOKER` Switch** | Relies on `authenticated` having `SELECT` RLS on `workspaces` and `workspace_entitlements` | Verified `members_or_admin_read_workspaces` and `members_or_admin_read_entitlements` grant member read access cleanly without recursion; covered by `phase01_reconcile_checks.sql` & `phase4_rls_isolation.sql` |
| **Single-Admin Unique Index (`uidx_admin_user_roles_single_active`)** | Applying `20261204180000` on an environment containing >1 active row in `admin_user_roles` fails loudly instead of silent mutation | Live DB has `0` rows; local `db reset` starts at `0`; verify `SELECT count(*) FROM admin_user_roles WHERE is_active = true AND revoked_at IS NULL` before production push |
| **Account Deletion Partial Failure (`updateUserById`)** | If Auth ban succeeds on retry AFTER `workspaces`/`user_profiles` closed, GoTrue invalidates subsequent JWT `getUser()` calls | All DB anonymization & credential revocation run idempotently before Auth ban, and incomplete Auth ban stays resumable via `data_requests.status = 'processing'`; covered by unit tests |
| **Migration Repair (`20261203153000`, `20261204150000`) & Push (`20261204180000`)** | Pushing without repairing both out-of-band Phase 01 versions in `schema_migrations` risks DDL replay errors | Strictly follow [22_PRODUCTION_MIGRATION_RUNBOOK.md](file:///C:/Users/vikas/AI-Product-OS/Projects/Biolio/web/docs/supabase-production/22_PRODUCTION_MIGRATION_RUNBOOK.md) (`pg_dump` -> `migration repair` -> `db push --dry-run` -> `db push`) |
| **Legacy `creator-api` Traffic (`P0-04`)** | Deleting `creator-api` before checking logs & exporting `creator_pages` (`7` rows) breaks legacy URLs | Kept untouched until founder checks logs, exports backup, and explicitly approves deletion |
