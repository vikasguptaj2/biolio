# 09 — Multi-Tenant Isolation & Cross-Tenant Defense

Biolio isolates creator workspaces across **four enforcement layers** so neither client SDK calls nor privileged server routes can cross tenant boundaries.

---

## 1. Layer 1 — Application Guard (`lib/server/http/guard.ts` & `lib/server/entitlements/guard.ts`)

1. **`requireWorkspaceAccess`:**
   - Verifies the authenticated Supabase Auth user (`supabase.auth.getUser()`).
   - Queries `user_profiles.account_status` cleanly via typed `adminDb` (`"user_profiles"`) and blocks suspended/disabled accounts.
   - Resolves active membership from `workspace_members` (`status = 'active'`) with fallback to direct ownership on `workspaces.owner_id`.
   - Checks role hierarchy (`owner`, `admin`, `editor`, viewer) and calls `evaluateWorkspaceEntitlements` when a specific product `module` (`bio` or `instagram_automation`) is required.
2. **Typed Enforcement:** Replaced `as never` wrappers in `lib/server/http/guard.ts` and `lib/server/entitlements/guard.ts` so column selections and status predicates typecheck directly against `Database`.

---

## 2. Layer 2 — PostgreSQL RLS & Helper Predicates

- `public.is_active_workspace_member(p_workspace_id uuid)` (`STABLE SECURITY DEFINER`, `SET search_path = public, pg_temp`) checks `(SELECT auth.uid())` against active rows in `workspace_members`.
- `public.can_edit_workspace(p_workspace_id uuid)` validates membership with `role IN ('owner', 'admin', 'editor')`.
- **Hardened `public.is_module_unlocked(p_workspace_id uuid, p_module text)` (`20261203153000`, `S17`):**
  - Previously executable by `authenticated` for any UUID without checking membership.
  - Now requires `auth.role() = 'service_role'` OR active membership (`is_active_workspace_member(p_workspace_id)`) before evaluating `workspace_entitlements`, returning `false` cleanly for non-members.

---

## 3. Layer 3 — Composite Foreign Keys

Schema design in `002_v6_tables_and_composite_constraints.sql` binds child content directly to `(bio_profile_id, workspace_id)` and Cloudinary references to `media_assets(id, workspace_id)` on `bio_profiles`, `bio_gallery_items`, `bio_blog_posts`, and `bio_collaborations`. Even with a guessed UUID, PostgreSQL rejects attaching another workspace's image or block.

---

## 4. Layer 4 — Transactional Regression Verification

- **`supabase/tests/phase4_rls_isolation.sql`:** Verifies cross-workspace read isolation between Owner A and Owner B across `workspaces`, `user_profiles`, `workspace_members`, draft `bio_profiles`, `media_assets`, `bio_links`, `bio_gallery_items`, `bio_collaborations`, `bio_blog_posts`, `bio_contact_submissions`, `analytics_events`, `subscriptions`, `payments`, and `checkout_sessions`.
- **`supabase/tests/phase01_reconcile_checks.sql`:** Adds a cross-tenant `authenticated` check verifying `public.is_module_unlocked(v_workspace_id, 'bio')` and `('instagram')` return `false` for non-member `stranger_id`.
