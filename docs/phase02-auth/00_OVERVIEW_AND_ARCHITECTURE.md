# Biolio Phase 02 — Authentication, Onboarding, Session & Lifecycle Architecture

## Scope & Authoritative Code Paths

Phase 02 finalizes creator and single-admin identity, onboarding, session handling, password recovery/change, data export, and account closure without mixing creator and administrator planes:

- **Unified Creator Session Resolver:** [`lib/server/http/guard.ts`](file:///c:/Users/vikas/AI-Product-OS/Projects/Biolio/web/lib/server/http/guard.ts) and [`lib/supabase/server.ts`](file:///c:/Users/vikas/AI-Product-OS/Projects/Biolio/web/lib/supabase/server.ts) expose `resolveCreatorSessionContext` and `requireAuthenticatedCreator`, backed by [`lib/creator-auth-state.ts`](file:///c:/Users/vikas/AI-Product-OS/Projects/Biolio/web/lib/creator-auth-state.ts) (`classifyCreatorAuthState` covering all 8 fail-closed creator states including `service_unavailable` and `inconsistent_state`).
- **Single-Admin Control Plane Isolation:** [`lib/admin-auth.ts`](file:///c:/Users/vikas/AI-Product-OS/Projects/Biolio/web/lib/admin-auth.ts), [`app/api/admin/auth/route.ts`](file:///c:/Users/vikas/AI-Product-OS/Projects/Biolio/web/app/api/admin/auth/route.ts), [`app/api/admin/step-up/route.ts`](file:///c:/Users/vikas/AI-Product-OS/Projects/Biolio/web/app/api/admin/step-up/route.ts), and `uidx_admin_user_roles_single_active` restrict administrative access to at most one active `super_admin` (`mfa_enforced = false`), isolated cookie sessions (`__Host-biolio_admin` in production / `biolio_admin_session` in development), and explicit exclusion from creator workspace onboarding (`ADMIN_IDENTITY_CANNOT_BE_CREATOR`).
- **Ephemeral Reauthentication Hygiene:** Temporary GoTrue sessions created via `signInWithPassword` during authenticated password change ([`app/api/auth/password/change/route.ts`](file:///c:/Users/vikas/AI-Product-OS/Projects/Biolio/web/app/api/auth/password/change/route.ts)) and Supabase-backed admin password checks/step-up ([`lib/admin-auth.ts`](file:///c:/Users/vikas/AI-Product-OS/Projects/Biolio/web/lib/admin-auth.ts)) are immediately revoked in `finally` blocks using `signOut({ scope: "local" })`.

## Rate-Limit Dependency & Protected Auth Surface

Five security-sensitive endpoints call `public.consume_rate_limit(p_bucket_key, p_window_seconds, p_max_hits)` fail-closed and return HTTP `503` (never bypassing rate limits) if the RPC errors:

- [`app/api/auth/resend-confirmation/route.ts`](file:///c:/Users/vikas/AI-Product-OS/Projects/Biolio/web/app/api/auth/resend-confirmation/route.ts)
- [`app/api/auth/password/reset/route.ts`](file:///c:/Users/vikas/AI-Product-OS/Projects/Biolio/web/app/api/auth/password/reset/route.ts)
- [`app/api/auth/password/change/route.ts`](file:///c:/Users/vikas/AI-Product-OS/Projects/Biolio/web/app/api/auth/password/change/route.ts)
- [`app/api/admin/auth/route.ts`](file:///c:/Users/vikas/AI-Product-OS/Projects/Biolio/web/app/api/admin/auth/route.ts)
- [`lib/server/admin/rate-limit.ts`](file:///c:/Users/vikas/AI-Product-OS/Projects/Biolio/web/lib/server/admin/rate-limit.ts)

`public.rate_limits` is purged of expired rows alongside operational cleanup in [`app/api/jobs/purge/route.ts`](file:///c:/Users/vikas/AI-Product-OS/Projects/Biolio/web/app/api/jobs/purge/route.ts).
