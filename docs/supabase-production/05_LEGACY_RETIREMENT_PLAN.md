# 05 — Legacy Component & Code Retirement Plan (`S03`)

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

## 2. Database & Edge Objects (`S03` Caller & Data Analysis)

| Object | Live State (`ainjrwbmsndsypbblqqo`) | Caller & Risk Analysis | Phase 01 Action & Future Retirement Gate |
| :--- | :--- | :--- | :--- |
| `public.admin_mfa_factors` | `0` rows | Zero Next.js callers; locked by `deny_all_client_access` + zero `anon`/`authenticated` grants | Preserved non-destructively in Phase 01; safe to drop after production single-admin soak |
| `public.billing_plans (id='free')` | Historical row | Superseded by `free_default` (`Starter (Biolio Bio Free)`) | Marked `is_active_for_sale = false` in `20261203153000`; never hard-delete while historical references may exist |
| `creator-api` Edge Function (`verify_jwt: false`) | `ACTIVE` (`5e3d3816-4a6f-456c-982a-435f1c71c6d0`) | **Verified zero local Edge Function source directory (`supabase/functions/` absent) and zero callers in Next.js `app/` or `lib/`**. Directly executes REST queries via `service_role` against v0 tables (`create_creator_page`, `save_creator_page`, `creator_analytics`) bypassing RLS if called externally (`P0-04`) | Preserved live only pending explicit founder sign-off; before disabling/deleting Edge Function in Dashboard/CLI, export snapshot of `creator_pages` (`7` rows), `page_tabs` (`21`), `page_blocks` (`37`) |
| `creator_pages`, `page_tabs`, `page_blocks`, `page_events`, `contact_messages` | `7`, `21`, `37`, `0`, `0` rows | Legacy v0 Link-in-Bio schema; zero active Biolio Bio routes read/write them | Left intact with RLS enabled; export/migrate if needed before decommissioning `creator-api` |
| `instagram_accounts`, `legacy_automation_rules_v0`, `dm_logs` | `1`, `1`, `1` rows | Preserved per Instagram pause mandate (`automationPaused: true`) | `20261203153000` cached `(SELECT auth.uid())`; `20261204150000` restricts policies to `TO authenticated` and adds explicit `WITH CHECK` on `UPDATE` |

---

## 3. Repository Hygiene Candidates (Out of Phase 01 Scope — Require Explicit Sign-Off)

- `app/api/admin/ops/route.ts` (`410 GONE` stub, `P2-09`) — retained intentionally so external callers receive `410` until removal is explicitly approved.
- Sibling folders `Projects/Biolio/02-New-Implementation/` and `Projects/Biolio/web-next-security-20261118/` — external to `Projects/Biolio/web` and untouched.
