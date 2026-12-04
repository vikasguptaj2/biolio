# 11 — Row-Level Security (RLS) & Tenant Isolation Audit (§8.3)

## 1. Overall RLS Coverage Verification

- **100% RLS Enablement Confirmed:** Every single one of the **`60` `public` tables** and **`2` `private_integrations` tables** on `ainjrwbmsndsypbblqqo` has `rowsecurity = true`.
- **Composite Foreign Key Defense-in-Depth:** Verified in schema indexes/constraints (`002`, live DB inspect): content and billing tables (`bio_links`, `bio_gallery_items`, `bio_blog_posts`, `bio_collaborations`, `bio_contact_submissions`, `bio_published_versions`, `automation_rules`, `automation_executions`, `automation_attempts`) enforce composite FKs pairing `(bio_profile_id, workspace_id)` and `(media_asset_id, workspace_id)`, preventing cross-tenant asset linking even at the DB constraint layer.

---

## 2. Role Access Matrix Verified Against Deployed Policies & Grants

| Role | Tenant / Admin / Secret Tables | Public Catalog & Published Bio Access | Direct Write Bypass Risk via PostgREST |
| :--- | :--- | :--- | :--- |
| **`anon`** | Zero rows readable/writable on `workspaces`, `user_profiles`, `bio_profiles`, `bio_links` drafts, `bio_contact_submissions`, `admin_*`, `payments`, `subscriptions`, `private_integrations.*` | `bio_templates` (active catalog), `reserved_handles`, plus 4 public `SECURITY DEFINER` RPCs (`public_get_bio`, `public_list_bio_handles`, `public_list_bio_pages`, `check_creator_handle`) | **Note `P0-04`:** External callers CAN invoke legacy Edge Function `creator-api` (`verify_jwt: false`), which executes REST queries with `service_role`, bypassing all RLS on `creator_pages`/`page_blocks`! |
| **`authenticated`** | Scoped via `is_active_workspace_member(workspace_id)` and `can_edit_workspace(workspace_id)`. `user_profiles` restricted to `auth.uid() = id` (with column grant limits verified on `workspaces` where only `name` & `creator_role` allow `UPDATE`) | Read catalog + own workspace rows; `provision_bio_workspace` / `provision_workspace_and_claim_handle` `SECURITY DEFINER` RPCs assign caller `auth.uid()` as `owner` | **Positive Check (`018`, `010`):** Critical quota, entitlement, payment, admin, and handle-swap columns are revoked from direct authenticated `UPDATE`; mutations route through hardened RPCs (`save_bio_studio`, `change_bio_publication`). **Gap (`P1-12`):** `14` RLS policies re-evaluate `auth.<fn>()` per row + `3` multiple permissive policy pairs (`user_profiles`, `reserved_handles`). |
| **`service_role`** | Full access (RLS bypass) — used solely in Next.js server routes (`createAdminClient()`) after `requireWorkspaceAccess` or `requireAdminPermission`, EXCEPT inside `creator-api` Edge Function (`P0-04`). | Full access | Never exposed to browser clients (`server-only` import verified in `lib/supabase/admin.ts`). |

---

## 3. `SECURITY DEFINER` Function Audit

Checked `public` + `private_integrations` routines (`steps/4530` & `get_advisors`):
- **Publicly Executable (`anon` + `authenticated`):**
  - `public_get_bio(p_handle)`: Reads only `bio_published_versions` joined with active/normal `bio_profiles`, `workspaces`, and `user_profiles` -> **Safe** (returns published immutable snapshot only).
  - `check_creator_handle(p_handle)`: Returns status enum (`available | reserved | taken | invalid`) without leaking owner PII -> **Safe**.
  - `public_list_bio_handles()` / `public_list_bio_pages()`: Returns sitemap/public published handles only -> **Safe**.
- **Authenticated Executable:**
  - `can_edit_workspace`, `is_active_workspace_member`, `is_module_unlocked`, `provision_bio_workspace`, `provision_workspace_and_claim_handle`: Scope strictly to `auth.uid()`.
  - `has_admin_permission`: Exists on `authenticated` grant; actual Admin Console routes use server `admin_sessions` + `service_role`, not Postgres RLS JWTs.
- **Service-Role Only (`REVOKE ALL FROM PUBLIC/anon/authenticated` verified):** `save_bio_studio`, `change_bio_publication`, `submit_bio_inquiry`, `record_link_click`, `process_razorpay_payment`, `process_razorpay_refund`, `reserve_media_upload`, `admin_*` (10+ RPCs), and `private_integrations.*` (`bootstrap_first_super_admin`, `claim_next_jobs`, `reserve_automation_execution`).

---

## 4. Schema Client Usage Bug Blocking Credential Purge (`P0-05`)

- `supabase-js` PostgREST exposes `private_integrations` only via `.schema("private_integrations").from("instagram_credentials")`. Calling `.from("private_integrations.instagram_credentials")` (`app/api/account/delete/route.ts:65`, `app/api/instagram/*`, `app/api/jobs/refresh-tokens`) silently targets `public` instead of `private_integrations`.

*Runtime Verification Note:* Direct cross-tenant JWT runtime tests using two authenticated creator sessions were **Blocked by missing valid `.env.local` keys & read-only restriction** (cannot create/mutate test users or rows); static policy, grant, composite-FK, and `pgTAP` SQL verification scripts (`007`, `supabase/tests/*.sql`) confirm design enforcement.
