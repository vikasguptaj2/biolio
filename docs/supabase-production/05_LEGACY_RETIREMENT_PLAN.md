# 05 — Legacy Component & Code Retirement Plan

Phase 01 preserves historical data cleanly while identifying every legacy v0 artifact, retired MFA file, and dead stub so zero active Creator/Bio data is broken before cutover.

---

## 1. Retired Admin TOTP / MFA Code (Safe for Immediate Local Removal)

Under Single Super Admin architecture (`S08`), password-only `15m` step-up + IP allowlist + IP/UA binding replaced TOTP MFA. Five legacy files were neutralized into zero-import stubs pending physical file deletion (done cleanly in the founder PowerShell handoff script):

| File Path | Replacement / Rationale |
| :--- | :--- |
| `lib/server/admin/mfa.ts` | Replaced by password-only step-up (`updateAdminSessionStepUp`) and IP/UA binding in `lib/admin-auth.ts` |
| `components/admin/admin-mfa-enrollment.tsx` | Enrollment UI removed from `/admin` navigation & sidebar |
| `app/admin/security/mfa/page.tsx` | Route decommissioned; nav link removed from `app/admin/layout.tsx` |
| `app/api/admin/mfa/setup/route.ts` | Endpoint retired cleanly |
| `app/api/admin/mfa/verify/route.ts` | Endpoint retired cleanly |

---

## 2. Database-Level Retired Objects (Preserved Non-Destructively)

| Object | Live State (`ainjrwbmsndsypbblqqo`) | Phase 01 Action | Future Retirement Gate |
| :--- | :--- | :--- | :--- |
| `public.admin_mfa_factors` | `0` rows | Retained with `deny_all_client_access` RLS & zero client privileges | May be archived/dropped in Phase 02 after production admin cutover |
| `public.billing_plans (id='free')` | Legacy free plan row | Marked `is_active_for_sale = false` in `20261203153000`; `free_default` is canonical | Never hard-delete while historical references may exist |
| `creator-api` Edge Function (`verify_jwt: false`) | `ACTIVE` (`5e3d3816-4a6f-456c-982a-435f1c71c6d0`) | Documented untouched (`P0-04` backlog) | Export snapshot of `creator_pages` (`7` rows), `page_tabs` (`21`), `page_blocks` (`37`) and verify zero traffic before disabling/deleting Edge Function |
| `creator_pages`, `page_tabs`, `page_blocks`, `page_events`, `contact_messages` | `7`, `21`, `37`, `0`, `0` rows | Left intact with RLS enabled | Migrate any desired v0 bio records to v6 `bio_profiles` prior to archiving/dropping |
| `instagram_accounts`, `legacy_automation_rules_v0`, `dm_logs` | `1`, `1`, `1` rows | Preserved per IG freeze mandate; RLS updated to `(SELECT auth.uid())` in `20261203153000` | Freeze boundary — revisit only when Instagram Auto DM phase unfreezes |

---

## 3. Repository Hygeine Candidates (Out of Phase 01 Scope — Require Explicit Sign-Off)

- `app/api/admin/ops/route.ts` (`P2-09` historical stub) — audit remaining callers before deletion.
- Sibling folders `Projects/Biolio/02-New-Implementation/` and `Projects/Biolio/web-next-security-20261118/` (seen in git worktree check `7fb6a32`) — external to `Projects/Biolio/web` and untouched in Phase 01.
