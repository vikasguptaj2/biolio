# 16 — Database Functions & RPC Security Surface (`S17`)

All privileged database mutations in Biolio run through parameterized PL/pgSQL `SECURITY DEFINER` RPCs with pinned `SET search_path` and strict role grants.

---

## 1. Public (`anon` + `authenticated`) Executable RPCs

Live `pg_proc` inspection confirmed four intentional public `SECURITY DEFINER` RPCs:

| RPC | Purpose & Safety Justification |
| :--- | :--- |
| `public.public_get_bio(p_handle text)` | Returns public JSON snapshot only when `is_published = true` and `moderation_state = 'normal'` |
| `public.public_list_bio_handles()` | Lists active published handles for static discovery & sitemap routes |
| `public.public_list_bio_pages()` | Returns published handle + blog slug / gallery ID arrays for `app/sitemap.ts` |
| `public.check_creator_handle(p_handle text)` | Validates format + availability + `reserved_handles` without leaking user PII |

---

## 2. Creator (`authenticated`) Executable RPCs

- `provision_bio_workspace(p_handle, p_display_name, p_creator_role, p_template_id)`: Idempotent atomic onboarding provisioning.
- `provision_workspace_and_claim_handle(...)`: Legacy/general workspace provisioning wrapper.
- `is_active_workspace_member(p_workspace_id)`: Cached RLS membership check (`(SELECT auth.uid())`).
- `can_edit_workspace(p_workspace_id)`: Cached editor/admin/owner check.
- `has_admin_permission(p_permission_id)`: Cached admin RBAC check.
- `is_module_unlocked(p_workspace_id, p_module)`: **Hardened in `20261203153000`** — requires `service_role` or `is_active_workspace_member(p_workspace_id)` before evaluating module lock state (`false` otherwise).
- `get_bio_analytics(p_workspace_id, p_from, p_to)`: Returns retention-bounded analytics aggregates.
- `preview_coupon(...)`: Authenticated checkout discount preview (`billing_interval` overload).

---

## 3. `service_role`-Only Privileged RPCs

| RPC Domain | Functions & Phase 01 Changes |
| :--- | :--- |
| **Bio Studio & Inquiries** | `save_bio_studio`, `publish_bio_snapshot`, `change_bio_publication`, `submit_bio_inquiry`, `public_bio_link`, `record_link_click`, `reserve_media_upload`, `purge_expired_analytics` |
| **Entitlements & Billing** | `project_workspace_entitlements(uuid)` (updated `ig_state := 'locked'`), `reserve_coupon_for_checkout` (duplicate overload dropped), `confirm_coupon_redemption`, `release_coupon_reservation`, `process_razorpay_payment`, `process_razorpay_refund`, `cancel_bio_prepaid_period` |
| **Single Super Admin** | `admin_bootstrap_super_admin(uuid)` (single active `super_admin`, workspace-member guard, `mfa_enforced = false`), `admin_get_health_snapshot(uuid, text)` (updated in `20261203153000` to inspect `'dead_letter'`/`'paused'` instead of nonexistent `'failed'`), `admin_reserve_refund`, `admin_set_promotion_status`, `admin_create_coupon_campaign` |
| **Private Instagram Secret RPCs (New `S17`)** | `upsert_instagram_credentials(uuid, text, integer)`, `get_instagram_credentials(uuid)`, `delete_instagram_credentials(uuid)` — grant `service_role` controlled access to `private_integrations.instagram_credentials` without exposing the `private_integrations` schema over PostgREST |
