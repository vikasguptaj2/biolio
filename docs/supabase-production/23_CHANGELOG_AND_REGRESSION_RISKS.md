# 23 — Phase 01 Changelog & Regression Risks

---

## 1. Change Inventory

### Database, Config & Tests (`20261203153000` & `20261204150000`)
- **Added Migrations:**
  - `supabase/migrations/20261203153000_phase01_reconcile_and_hardening.sql`: S08, S16, S17, S18, S19 forward reconciliation (`last_seen_at`, `free_default`, `project_workspace_entitlements`, `is_module_unlocked`, `admin_get_health_snapshot`, `upsert/get/delete_instagram_credentials`, `feature_flags`, `reserved_handles`, legacy overload drops, `deny_all_client_access` on `8` internal tables, `20` indexes).
  - `supabase/migrations/20261204150000_phase01_final_hardening.sql`: Aligns `admin_manage_role` (`mfa_enforced = false`), `workspace_entitlements` column defaults (`ig_state = 'locked'`, quota `0`), `bio_links_url_check` (`https://`/`mailto:`/`tel:` without control chars), IG v0 RLS `TO authenticated` + `WITH CHECK`, revokes unused `anon` column grants on `bio_profiles`/`bio_blog_posts`, narrows `authenticated` `INSERT` columns on `data_requests`/`moderation_appeals`/`support_tickets`, revokes `gen_opaque_token` from `PUBLIC`/`anon`, and creates `39` active `idx_fk_*` indexes.
- **Updated Local Config & Types:**
  - `supabase/config.toml` (added `/auth/continue`, `/auth/reset-password`, `/reset-password` redirect URLs for `127.0.0.1:3000`, `localhost:3000`, `https://biolio.site`), `src/types/database.types.ts`, `types/database.types.ts`, `package.json` (`typecheck`: `next typegen && tsc --noEmit`).
- **Tests Added & Expanded:**
  - `tests/phase01-hardening.test.mjs` (added direct runtime unit tests for `resolveClientIp`, `sanitizeHtml`, `markdownToSafeHtml`, `parsePublicVideoLink`, `normalizePublicHttpsUrl`, `evaluateWorkspaceEntitlements`, `pausedFeature`, plus purge/guard/contact/delete/legal assertions).
  - `supabase/tests/phase01_reconcile_checks.sql` (fixed column/literal checks and added `20261204150000` assertions).

### Single Super Admin & API Hardening
- **Shared Proxy IP (`lib/server/http/client-ip.ts`):** Extracted `resolveClientIp` prioritizing trusted proxy headers (`x-vercel-forwarded-for`, `cf-connecting-ip`, `fly-client-ip`, `x-real-ip`) before rightmost valid `x-forwarded-for` entry; re-exported in `lib/admin-auth.ts`.
- **Rotation-Safe Auth & Atomic Rate Limiting:** Hardened `lib/admin-auth.ts`, `lib/server/admin/rate-limit.ts`, `app/api/admin/auth/route.ts`, and `app/api/admin/step-up/route.ts` to block Supabase Auth password fallback when scrypt `ADMIN_PASSWORD_HASH` is active, provision bootstrap identities with `crypto.randomBytes(32)`, enforce `consume_rate_limit` (`900s / 8 hits`), return `403 FORBIDDEN` on IP allowlist rejection, and standardize error envelopes.
- **Sanitized RPC Errors & Retired Surfaces:** Added `adminRpcErrorResponse` and `RouteAccessError` handling inside `adminErrorResponse` (`lib/server/admin/http.ts`) so admin routes return `403 CSRF_REJECTED` cleanly instead of masking origin rejections as `500`, removed raw SQL error text across `app/api/admin/{flags,moderation,promotions,settings,users,billing}/route.ts`, `app/api/admin/workspaces/[workspaceId]/route.ts`, and `app/admin/health/page.tsx`; `app/api/admin/ops/route.ts` returns HTTP `410 GONE`; removed `5` deprecated MFA files cleanly.

### Public Routes, Purge, Analytics, Privacy & Legal Copy
- **Loopback HTTP Header Fix:** Updated `next.config.ts` (`has`/`missing` host rule for `localhost`/`127.0.0.1`) and `proxy.ts` (`publicNotFoundResponse`) so production loopback `next start` serves `200`/`404` without forcing HSTS or `upgrade-insecure-requests` over plain HTTP localhost, while preserving full TLS headers for HTTPS production hosts.
- **Workspace Ambiguity & Entitlements:** Updated `lib/server/http/guard.ts` (`.limit(2)` -> `409 WORKSPACE_AMBIGUOUS`, fail-closed `verifySameOrigin`) and `lib/server/entitlements/guard.ts` (`module: "bio" | "instagram_automation" | "none"`).
- **Analytics, Redirects & Contact Intake:** Updated `/api/jobs/purge/route.ts` (replaced broken `occurred_at` filter with `purge_expired_analytics()` RPC, cleans `rate_limits`/`admin_sessions`/`media_upload_intents`, fails `500` on errors), `lib/server/analytics/record.ts` (`resolveClientIp`, Next prefetch/bot filtering, structured logging), `/app/r/[token]/route.ts` & `app/api/bio/contact/route.ts` (`feature.public_contact_inquiries` gate + Next `after()` capture), and `app/api/bio/inquiries/route.ts` (`503` vs `404` status hygiene).
- **DPDP Export/Delete, XSS & Legal Copy:** Updated `app/api/account/export/route.ts` (uses `module: "none"`, exports `bio_collaborations`, `media_assets`, `bio_published_versions`), `app/api/account/delete/route.ts` (mandatory `security_events` insert, unpublishes & anonymizes `bio_profiles`, disconnects IG, anonymizes email, bans Auth user via `auth.admin.updateUserById`, signs out), `lib/server/sanitize/html.ts` (`extractTagAttributes` + decoded entity URL safety), `components/blog/tiptap-{content,editor}.tsx`, and `app/{terms,refunds}/page.tsx` (prepaid/free-pilot wording).

---

## 2. Regression Risks & Mitigations

| Risk Area | Failure Mode | Mitigation / Check |
| :--- | :--- | :--- |
| **Loopback vs TLS Header Branching (`next.config.ts`, `proxy.ts`)** | Reverse proxy passing non-localhost `Host` over HTTP could omit HSTS, or wrong regex could affect TLS hosts | Verify both `localhost:3100` HTTP (no HSTS) and production HTTPS deployment headers post-deploy |
| **Proxy IP Resolution (`ADMIN_IP_ALLOWLIST`)** | Trusted header mismatch on host proxy could misclassify operator IP | `resolveClientIp` prioritizes verified platform headers first and includes unit tests; verify under real proxy before tightening allowlist |
| **Account Deletion Auth User Ban (`updateUserById`)** | Type mismatch or auth outage could abort mid-deletion if called before DB cleanup | `delete/route.ts` executes mandatory `security_events` insert first and throws cleanly on failure; verified via `pnpm typecheck` |
| **Migration Repair (`20261203153000`) & Push (`20261204150000`)** | Pushing without repairing out-of-band `20261203153000` history could re-run or error on remote `schema_migrations` | Strictly follow [22_PRODUCTION_MIGRATION_RUNBOOK.md](file:///C:/Users/vikas/AI-Product-OS/Projects/Biolio/web/docs/supabase-production/22_PRODUCTION_MIGRATION_RUNBOOK.md) (`migration repair` -> `db push --dry-run` -> `db push`) |
| **Legacy `creator-api` Traffic (`P0-04`)** | Deleting `creator-api` before exporting `creator_pages` breaks historical legacy URLs | Kept untouched until explicit founder sign-off after backup |
