# 09 — Multi-Tenant Isolation & Cross-Tenant Defense (`S07`)

Biolio isolates creator workspaces across **four enforcement layers** so neither client SDK calls nor privileged server routes can cross tenant boundaries.

---

## 1. Layer 1 — Application Guard (`lib/server/http/guard.ts` & `lib/server/entitlements/guard.ts`)

1. **`requireWorkspaceAccess`:**
   - Verifies the authenticated Supabase Auth user (`supabase.auth.getUser()`).
   - Queries `user_profiles.account_status` cleanly via typed `adminDb` and blocks suspended/disabled accounts (`403 ACCOUNT_SUSPENDED`).
   - Resolves active membership from `workspace_members` (`status = 'active'`, `.limit(2)`) with fallback to direct ownership on `workspaces.owner_id` (`.limit(2)`). If `> 1` active workspace matches, explicitly fails with **HTTP `409 WORKSPACE_AMBIGUOUS`** rather than silently picking an arbitrary tenant (`S07`).
   - Checks role hierarchy (`editor` -> `admin` -> `owner`) and calls `requireEntitlement` when `module` is `"bio"` or `"instagram_automation"` (skipping module lock checks only when `module: "none"`, e.g., DPDP account export/erasure while still checking active workspace status).
2. **`verifySameOrigin` CSRF Defense:**
   - Rejects mismatched `origin` or non-`same-origin` `sec-fetch-site`, and fails closed (`403 CSRF_REJECTED`) if mutation requests omit `origin`, `sec-fetch-site: same-origin`, and matching `referer`.

---

## 2. Layer 2 — PostgreSQL RLS & Helper Predicates

- `public.is_active_workspace_member(p_workspace_id uuid)` (`STABLE SECURITY DEFINER`, `SET search_path = public, pg_temp`) checks `(SELECT auth.uid())` against active rows in `workspace_members`.
- `public.can_edit_workspace(p_workspace_id uuid)` validates membership with `role IN ('owner', 'admin', 'editor')`.
- **Hardened `public.is_module_unlocked(p_workspace_id uuid, p_module text)` (`20261203153000`):** Requires `auth.role() = 'service_role'` OR active membership (`is_active_workspace_member(p_workspace_id)`) before evaluating `workspace_entitlements`, returning `false` cleanly for non-members.
- **Hardened Legacy IG v0 RLS (`20261204150000`):** Scopes `instagram_accounts`, `legacy_automation_rules_v0`, and `dm_logs` policies strictly `TO authenticated` (instead of `TO public`) and adds explicit `WITH CHECK` clauses on all `UPDATE` policies to stop `user_id`/`ig_account_id` reassignment.

---

## 3. Layer 3 — Composite Foreign Keys

Schema design binds child content directly to `(bio_profile_id, workspace_id)` and Cloudinary references to `media_assets(id, workspace_id)` on `bio_profiles`, `bio_gallery_items`, `bio_blog_posts`, and `bio_collaborations`. Even with a guessed UUID, PostgreSQL rejects attaching another workspace's image or block.

---

## 4. Layer 4 — Transactional Regression Verification

- **`supabase/tests/phase4_rls_isolation.sql`:** Verifies cross-workspace read isolation between Owner A and Owner B across `workspaces`, `user_profiles`, `workspace_members`, draft `bio_profiles`, `media_assets`, `bio_links`, `bio_gallery_items`, `bio_collaborations`, `bio_blog_posts`, `bio_contact_submissions`, `analytics_events`, `subscriptions`, `payments`, and `checkout_sessions`.
- **`supabase/tests/phase01_reconcile_checks.sql`:** Verifies `public.is_module_unlocked(v_workspace_id, 'bio')` and `('instagram_automation')` return `false` for non-member `stranger_id`, and validates `20261204150000` RLS/column-grant restrictions.
