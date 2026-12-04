# 08 — Authentication & Creator Account Lifecycle

---

## 1. Creator Authentication Flow

1. **Sign-Up / Sign-In UI:** `/signup`, `/signin`, and `/forgot-password` render accessible form controls (with explicit `id`/`name`/`htmlFor` bindings verified across Phase 01 `P3-01`) backed by Supabase Auth.
2. **Auth Callback & Password Reset:** `/auth/callback`, `/auth/continue`, `/reset-password` / `/auth/reset-password`, and `/auth/signout` handle PKCE code exchange, recovery links, and session termination.
3. **Request Middleware (`proxy.ts` → `lib/supabase/middleware.ts`):**
   - Refreshes creator Supabase cookies on `/dashboard/*` and `/onboarding`.
   - Unauthenticated requests to `/dashboard/*` or `/onboarding` redirect with `Cache-Control: private, no-store` to `/signin?next=...`.
   - Missing Supabase env vars or transient GoTrue outages fail closed to `authUnavailable` rather than granting unauthenticated access.

---

## 2. Onboarding & Workspace Provisioning

- Creator submits handle, display name, creator role, and chosen template (`sunday-studio`, `tokyo-cyber`, or `brutalist-raw`) via `app/onboarding/onboarding-form.tsx`.
- Live availability checks hit `/api/bio/handle/check` (`check_creator_handle` RPC, enforcing `reserved_handles` including `'content'` and `'inquiries'`).
- Provisioning runs idempotently via `provision_bio_workspace`, creating `workspaces`, `workspace_members` (`owner`), `bio_profiles`, and initial `workspace_entitlements` (starting on `free_default` with `ig_state = 'locked'`).

---

## 3. Account Export & Erasure Lifecycle (`P0-05`, `P2-06`)

### Data Export (`GET /api/account/export`)
- Authenticated via `requireWorkspaceAccess`.
- **Fixed Query Defect (`P0-05`):** Updated table lookup from nonexistent `"workspace_subscriptions"` to canonical `"subscriptions"` (`workspace_id` scoped) and removed `as never` casts so export payloads compile and execute against real schema.

### Account Closure / Erasure (`POST /api/account/delete`)
- Records an auditable `account.erasure_request` event in `public.security_events` (including `actor_user_id`, `endpoint`, `details`).
- Revokes stored Instagram credentials cleanly via `delete_instagram_credentials(p_user_id)` RPC rather than querying `private_integrations` over PostgREST or writing ad-hoc status fields.
- Preserves financial/billing/audit referential integrity while flagging account closure and revoking active integration credentials.
