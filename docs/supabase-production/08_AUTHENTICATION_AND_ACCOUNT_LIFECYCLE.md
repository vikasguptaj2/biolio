# 08 — Authentication & Creator Account Lifecycle

---

## 1. Creator Authentication Flow

1. **Sign-Up / Sign-In UI:** `/signup`, `/signin`, and `/forgot-password` render accessible form controls (with explicit `id`/`name`/`htmlFor` bindings verified across Phase 01 `P3-01`) backed by Supabase Auth.
2. **Auth Callback & Password Reset:** `/auth/callback`, `/auth/continue`, `/reset-password`, `/auth/reset-password`, and `/auth/signout` handle PKCE code exchange, onboarding continuation, recovery links, and session termination (all 4 callback/reset paths allowlisted in `supabase/config.toml`).
3. **Request Proxy Boundary (`proxy.ts` → `lib/supabase/middleware.ts`):**
   - Refreshes creator Supabase cookies on `/dashboard/*` and `/onboarding`.
   - Unauthenticated requests to `/dashboard/*` or `/onboarding` redirect with `Cache-Control: private, no-store` to `/signin?next=...`.
   - Missing Supabase env vars or transient GoTrue outages fail closed to `authUnavailable` rather than granting access.

---

## 2. Onboarding & Workspace Provisioning

- Creator submits handle (`3`–`30` chars matching `^[a-z0-9][a-z0-9_-]{2,29}$`), display name, creator role, and chosen template (`sunday-studio`, `tokyo-cyber`, or `brutalist-raw`) via `app/onboarding/onboarding-form.tsx`.
- Live availability checks hit `POST /api/bio/handle/check` (`check_creator_handle` RPC enforcing format + `reserved_handles` including `'content'` and `'inquiries'`).
- Provisioning runs idempotently via `provision_bio_workspace`, creating `workspaces`, `workspace_members` (`owner`), `bio_profiles`, and initial `workspace_entitlements` (starting with `bio_state = 'starter'` and `ig_state = 'locked'`).

---

## 3. Account Export & Erasure Lifecycle (`P0-05`, `P2-06`, `S21`)

*(Note: Dashboard self-serve export/delete UI triggers on `/dashboard/settings` remain queued for Phase 2 UI wiring; backend APIs are hardened and guarded now.)*

### Data Export (`POST /api/account/export`)
- Protected by `verifySameOrigin` and `requireWorkspaceAccess({ minRole: "owner", module: "none" })` so DPDP export rights remain accessible even if a product module were locked.
- Exports portable JSON (`export_version: "1.1"`) covering `user_profiles`, `workspaces`, `bio_profiles`, `bio_links`, `bio_gallery_items`, `bio_collaborations`, `bio_blog_posts`, `bio_published_versions` metadata, `media_assets` metadata, `bio_contact_submissions`, `automation_rules`, and `subscriptions` (fixed from nonexistent `workspace_subscriptions`).

### Account Closure / Erasure (`POST /api/account/delete`)
1. Protected by `verifySameOrigin`, `requireWorkspaceAccess({ minRole: "owner", module: "none" })`, and explicit handle confirmation matching `workspaceSlug`.
2. **Mandatory Audit Event:** Fails closed (`503`) if writing `account.erasure_request` into `public.security_events` fails (never silently swallowed).
3. **Integration Credential Revocation:** Looks up `instagram_connections(id)` for the workspace, calls `delete_instagram_credentials({ p_connection_id: conn.id })`, and marks `instagram_connections` `status = 'disconnected'`, `webhook_subscribed = false`, `is_paused = true`.
4. **Immediate Public Unpublish & PII Erasure:** Sets `bio_profiles` `is_published = false`, `current_published_version_id = null`, `allow_indexing = false` and clears display/bio/story/location/media/SEO fields; sets `workspaces.status = 'closed_anonymized'`; sets `user_profiles.account_status = 'suspended'`, `email = 'deleted-<userId>@deleted.biolio.invalid'`, `avatar_url = null`; updates & bans the Auth user via `auth.admin.updateUserById(..., { email, ban_duration: '876000h' })`; signs out active session (`Cache-Control: no-store`). Financial/audit foreign-key integrity (`payments`, `refund_events`) is preserved cleanly.
