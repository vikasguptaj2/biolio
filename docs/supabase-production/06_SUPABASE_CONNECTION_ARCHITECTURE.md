# 06 — Supabase Client & Connection Architecture

Biolio enforces strict separation between anonymous public reads, cookie-authenticated creator requests, and privileged server operations (`service_role`).

---

## 1. Client Wrapper Inventory

| Helper Module | Runtime Boundary | Auth Key & Context | Intended Usage |
| :--- | :--- | :--- | :--- |
| `lib/supabase/public.ts` (`createPublicClient`) | `"server-only"` (zero cookie dependency) | `NEXT_PUBLIC_SUPABASE_ANON_KEY` (`persistSession: false`, `cache: "no-store"`) | Public portfolio & handle reads (`public_get_bio`, `check_creator_handle`, `public_list_bio_pages` in `app/sitemap.ts`), readiness probe (`/api/ready`); note `public_list_bio_handles` remains in DB as a legacy sitemap helper |
| `lib/supabase/client.ts` (`createClient`) | Client components (`"use client"`) | `@supabase/ssr` `createBrowserClient` (`ANON_KEY`) | Creator interactive auth forms (`/signin`, `/signup`, `/onboarding`, password reset) |
| `lib/supabase/server.ts` (`createClient`) | `"server-only"` Server Components & Route Handlers | `@supabase/ssr` `createServerClient` (`ANON_KEY` + Next `cookies()`) | Authenticated creator workspace queries, `get_bio_analytics`, and session RPCs (`provision_bio_workspace`) under creator RLS |
| `lib/supabase/middleware.ts` (`updateSession`, via `proxy.ts`) | Next.js Proxy request boundary | `ANON_KEY` for `/dashboard`, `/onboarding`; admin cookie check for `/admin` | Refreshes creator sessions; redirects unauthenticated `/dashboard` or `/onboarding` traffic to `/signin?next=...` and `/admin/*` traffic without cookie to `/admin/login` |
| `lib/supabase/admin.ts` (`createAdminClient`) | `"server-only"` Server Components, API routes & cron jobs | `SUPABASE_SERVICE_ROLE_KEY` (`persistSession: false`, `autoRefreshToken: false`) | Privileged operations strictly after server-side guards (`requireWorkspaceAccess`, `requireAdminPermission`, cron secret auth, HMAC webhook verification) |

---

## 2. Shared Request & Type Infrastructure (`S06`, `S29`)

- **Single Canonical DB Types:** [src/types/database.types.ts](file:///C:/Users/vikas/AI-Product-OS/Projects/Biolio/web/src/types/database.types.ts) holds the canonical generated `Database` interface (`admin_sessions.last_seen_at`, RPCs, views); [types/database.types.ts](file:///C:/Users/vikas/AI-Product-OS/Projects/Biolio/web/types/database.types.ts) re-exports `../src/types/database.types`.
- **Generic Compatibility Bridge:** `lib/supabase/client.ts` and `lib/supabase/server.ts` contain the single documented `TypedSupabaseClient` bridge between `@supabase/ssr@0.5.2` and `@supabase/supabase-js@2.118.0`.
- **Unsafe Cast Cleanup:** Removed `as never` / `createClient as any` casts across verified API routes, server modules, admin pages, and guards; `"typecheck"` runs `"next typegen && tsc --noEmit"`.
- **Shared Proxy IP & Post-Response Execution:** [lib/server/http/client-ip.ts](file:///C:/Users/vikas/AI-Product-OS/Projects/Biolio/web/lib/server/http/client-ip.ts) centralizes trusted header extraction across admin auth, inquiries, and analytics; `/r/[token]` and `/api/bio/contact` use Next `after(...)` so analytics persistence does not block visitor redirect/receipt responses.

---

## 3. Private Schema Access Without Exposing `private_integrations`

`supabase/config.toml` exposes only `["public"]`. Calling `.from("private_integrations.table")` via PostgREST fails without exposing private schemas. Instead:
- `private_integrations.instagram_credentials` and `private_integrations.job_queue` stay unexposed with `deny_all_client_access` RLS.
- `/api/instagram/{callback,disconnect}`, `/api/jobs/refresh-tokens`, and `/api/account/delete` call `SECURITY DEFINER` `service_role` RPCs (`upsert_instagram_credentials`, `get_instagram_credentials`, `delete_instagram_credentials`).
