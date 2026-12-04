# 05 — Legacy Component & Code Retirement Plan (`S03`, Task 06)

Phase 01 preserves historical creator/billing data cleanly while isolating legacy v0 objects and removing deprecated MFA code so zero active Biolio Bio data is impacted.

---

## 1. Retired Admin TOTP / MFA Code (Physically Removed)

Under the Single Super Admin architecture (`S08`), password-only `15m` step-up + `ADMIN_IP_ALLOWLIST` + IP/UA binding replaced TOTP MFA. All `5` legacy MFA files and their empty route/component directories have been physically deleted from the repository:

| Removed File Path | Replacement / Rationale |
| :--- | :--- |
| `lib/server/admin/mfa.ts` (deleted) | Replaced by password-only step-up (`updateAdminSessionStepUp`) and IP/UA binding in `lib/admin-auth.ts` |
| `components/admin/admin-mfa-enrollment.tsx` (deleted) | Enrollment UI removed from `/admin` navigation & sidebar |
| `app/admin/security/mfa/page.tsx` (deleted) | Route decommissioned; nav link removed from `app/admin/layout.tsx` |
| `app/api/admin/mfa/setup/route.ts` (deleted) | Endpoint retired cleanly |
| `app/api/admin/mfa/verify/route.ts` (deleted) | Endpoint retired cleanly |

---

## 2. Database & Edge Objects (`S03` & Legacy `creator-api` Inspection)

### Live `creator-api` Edge Function Inspection (`5e3d3816-4a6f-456c-982a-435f1c71c6d0`)

Direct inspection of deployed Edge Function `creator-api` (`version: 1`, `status: ACTIVE`, `verify_jwt: false`, `ezbr_sha256: 242dced84550841d756422ea28cd89f1ee4ea5adf4ac66de096398f618380708`) confirmed:
- **Authentication & Service-Role Risk (`P0-04`):** `verify_jwt` is `false`. The function requires only the project `apikey` header on `POST` requests (plus a 64-hex capability token for owner-only actions `get_owner`, `save_page`, `publish`, `analytics`, `inbox`, `mark_message`), and executes REST/RPC calls using `SUPABASE_SECRET_KEYS.default` / `SUPABASE_SERVICE_ROLE_KEY`, bypassing RLS. CORS mirrors request `origin` (`*` default).
- **Touched Tables & RPCs:** Queries/mutates legacy v0 tables (`creator_pages`, `page_tabs`, `page_blocks`, `page_events`, `contact_messages`) and invokes PostgreSQL RPCs `consume_rate_limit`, `create_creator_page`, `save_creator_page`, and `creator_analytics`.
- **Caller & Repo Analysis:** There is **zero local `supabase/functions/creator-api` source directory** in `Projects/Biolio/web` and **zero Next.js `app/` or `lib/` callers**. Active Biolio Bio v6 profiles live strictly in `bio_profiles` / `bio_published_versions` via `public_get_bio`.
- **Preserved Legacy Rows on `ainjrwbmsndsypbblqqo`:** `creator_pages` (`7` rows), `page_tabs` (`21` rows), `page_blocks` (`37` rows), `page_events` (`0` rows), `contact_messages` (`0` rows).

### Full Disposition & Approval-Gated Retirement Procedure

| Object | Live State | Phase 01 Action | Approval-Gated Retirement Procedure |
| :--- | :--- | :--- | :--- |
| `creator-api` Edge Function (`verify_jwt: false`) | `ACTIVE` | Preserved live (zero unapproved remote mutations) | 1. Inspect last-30-day invocation logs in Supabase Dashboard -> **Edge Functions -> `creator-api`**.<br>2. Export pre-retirement `pg_dump` / JSON backup of `creator_pages` (`7`), `page_tabs` (`21`), `page_blocks` (`37`), `page_events`, `contact_messages`.<br>3. With explicit founder approval, disable/delete `creator-api` (`supabase functions delete creator-api`) and apply a dedicated follow-up SQL migration revoking `service_role` execute on `create_creator_page`, `save_creator_page`, and `creator_analytics`. |
| `creator_pages`, `page_tabs`, `page_blocks`, `page_events`, `contact_messages` | `7`, `21`, `37`, `0`, `0` rows | Kept intact with RLS enabled (`no direct anonymous or authenticated ...` `USING (false)` policies) | Retain archived in Postgres until founder approves migration to `bio_*` or post-backup archival drop |
| `public.admin_mfa_factors` | `0` rows | Preserved non-destructively (`deny_all_client_access`, zero `anon`/`authenticated` grants) | Safe to retain untouched for FK/schema history |
| `public.billing_plans (id='free')` | Historical row | Marked `is_active_for_sale = false` in `20261203153000` | Retain permanently for historical FK integrity |
| `public.apply_workspace_plan_entitlements(uuid,text,text,text)` | Absent live; created by `008` in local resets | Dropped cleanly in `20261204180000` | Superseded entirely by `project_workspace_entitlements(uuid)` |
| `instagram_accounts`, `legacy_automation_rules_v0`, `dm_logs` | `1`, `1`, `1` rows | Policies scoped `TO authenticated` + `WITH CHECK` (`20261204150000`) | Preserved per paused Instagram Automation policy |

---

## 3. Repository Hygiene Candidates (Out of Phase 01 Scope — Require Explicit Sign-Off)

- `app/api/admin/ops/route.ts` (`410 GONE` stub, `P2-09`) — retained intentionally so external callers receive `410` until removal is explicitly approved.
- Sibling folders `Projects/Biolio/02-New-Implementation/` and `Projects/Biolio/web-next-security-20261118/` — external to `Projects/Biolio/web` and untouched.
