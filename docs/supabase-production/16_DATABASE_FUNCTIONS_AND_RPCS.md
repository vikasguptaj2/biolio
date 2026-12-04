# 16 — Database Functions & RPC Security Surface (`S17`, Closure)

Live inspection verified **63 non-extension PL/pgSQL / SQL functions** pre-closure (`59` in `public`, `4` in `private_integrations`), with closure hardening applied in `20261204180000_phase01_closure_hardening.sql`. All privileged mutations run through parameterized RPCs with pinned `search_path` and explicit `REVOKE`/`GRANT` role scoping.

---

## 1. Public (`anon` + `authenticated` + `service_role`) RPCs

| Schema & Signature | Security Mode | Purpose & Safety Justification |
| :--- | :--- | :--- |
| `public.check_creator_handle(text)` | `SECURITY DEFINER`, `search_path=""` | Validates format, availability, and `reserved_handles` without leaking user/admin PII |
| `public.public_get_bio(text)` | `SECURITY DEFINER`, `search_path=""` | Returns public JSON snapshot only when `is_published = true`, `current_published_version_id IS NOT NULL`, `moderation_state = 'normal'`, and workspace is active |
| `public.public_list_bio_handles()` | `SECURITY DEFINER`, `search_path=""` | Lists active published handles |
| `public.public_list_bio_pages()` | `SECURITY DEFINER`, `search_path=""` | Returns published handles + blog slug / gallery ID arrays for `app/sitemap.ts` |

*(Plus `3` trigger helpers — `prevent_audit_log_mutation()`, `set_updated_at()`, `tg_set_updated_at()` — defined as `SECURITY INVOKER`, callable only inside table triggers.)*

---

## 2. Creator / Client (`authenticated` + `service_role`) RPCs

- **`SECURITY DEFINER` (`5` functions after `20261204180000`):**
  - `public.can_edit_workspace(uuid)` (`search_path=public, pg_temp`) — RLS editor/admin/owner check.
  - `public.is_active_workspace_member(uuid)` (`search_path=public, pg_temp`) — RLS member check (`wm.status = 'active'` and `up.account_status = 'active'`).
  - `public.has_admin_permission(text)` (`search_path=public, pg_temp`) — Admin RBAC helper.
  - `public.provision_bio_workspace(text, text, text, text)` (`search_path=""`) — Idempotent Bio onboarding transaction.
  - `public.provision_workspace_and_claim_handle(text, text, text, text[])` (`search_path=public, auth, pg_temp`) — General workspace/handle provisioning helper.
- **`SECURITY INVOKER` (`3` functions after `20261204180000`):**
  - `public.is_module_unlocked(uuid, text)` (`search_path=public, pg_temp`) — **Converted to `SECURITY INVOKER` in `20261204180000`**: eliminates `SECURITY DEFINER` owner (`current_user = 'postgres'`) privilege bypass, verifies caller identity (`service_role`, non-client internal owner without JWT, or `is_active_workspace_member`), and evaluates `workspaces` / `workspace_entitlements` under caller RLS (`REVOKE`d from `PUBLIC, anon`).
  - `public.get_bio_analytics(uuid, timestamptz, timestamptz)` (`search_path=public, pg_temp`) — Retention-bounded analytics query subject to caller RLS.
  - `public.gen_opaque_token(integer)` (`search_path=public, extensions, pg_temp`) — Column default token generator; `20261204150000` revokes `PUBLIC`/`anon` execution, leaving `authenticated` and `service_role`.

---

## 3. `service_role`-Only & Internal Functions

1. **`public` `SECURITY INVOKER` (`3`):** `reserve_media_upload(uuid, uuid, text)`, `submit_bio_inquiry(text, uuid, text, text, text, text, text, text)`, and trigger `snapshot_bio_image_details()`.
2. **`public` `SECURITY DEFINER` Triggers (`3`):** `enforce_workspace_resource_quota()`, `handle_new_auth_user()`, and `record_bio_handle_alias()`.
3. **`public` `SECURITY DEFINER` Admin RPCs (`13`):**
   - `admin_bind_refund_provider_id`, `admin_bootstrap_super_admin` (**hardened with `pg_advisory_xact_lock` + second-admin `23505` rejection in `20261204180000`**), `admin_create_coupon_campaign`, `admin_fail_refund_reservation`, `admin_get_health_snapshot` (`'dead_letter'`/`'paused'`), `admin_manage_role` (**blocks `'assign'` with `0A000` in single-admin mode as of `20261204180000`**), `admin_moderate_bio_profile`, `admin_reserve_refund`, `admin_set_feature_flag`, `admin_set_platform_setting`, `admin_set_promotion_status`, `admin_set_user_status`, `admin_set_workspace_status`.
4. **`public` `SECURITY DEFINER` Bio, Analytics & Rate-Limit RPCs (`8`):**
   - `change_bio_publication`, `consume_rate_limit`, `public_bio_link`, `publish_bio_snapshot`, `purge_expired_analytics`, `record_link_click`, `save_bio_studio`, plus ungranted legacy `save_bio_studio_v1` (`anon/auth/service_exec = false`).
5. **`public` `SECURITY DEFINER` Billing & Coupon RPCs (`11`, legacy `apply_workspace_plan_entitlements` removed in `20261204180000`):**
   - `cancel_bio_prepaid_period`, `confirm_coupon_redemption`, `expire_due_bio_subscriptions` (**expanded across all subscription modules + re-projection in `20261204180000`**), `expire_stale_checkout`, `preview_coupon` (called via `createAdminClient()` / `service_role`), `process_razorpay_payment`, `process_razorpay_refund`, `project_workspace_entitlements` (**clamps `ig_state = 'locked'` & quota `0` while `feature.instagram_automation_enabled = false` in `20261204180000`**), `record_razorpay_payment_failure`, `release_coupon_reservation`, `reserve_coupon_for_checkout`.
6. **`public` `SECURITY DEFINER` Private IG Secret RPCs (`3`):**
   - `upsert_instagram_credentials(uuid, text, integer)`, `get_instagram_credentials(uuid)` (scalar `text`), `delete_instagram_credentials(uuid)`.
7. **`public` `SECURITY DEFINER` Legacy v0 RPCs (`3`):** `create_creator_page`, `creator_analytics`, `save_creator_page` (retained only until approval-gated retirement of `creator-api` Edge Function).
8. **`private_integrations` Schema (`4` `SECURITY DEFINER`, schema not exposed via PostgREST):**
   - `admin_actor_has_permission(uuid, text, text)`, `bootstrap_first_super_admin(uuid, text)` (**`EXECUTE` revoked from `PUBLIC, anon, authenticated, service_role` in `20261204180000`**), `claim_next_jobs(text, text, integer, integer)`, `reserve_automation_execution(...)` (`service_role`).
