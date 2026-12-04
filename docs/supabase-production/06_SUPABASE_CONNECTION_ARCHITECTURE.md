# 06 — Supabase Client & Connection Architecture

Biolio enforces a strict separation between anonymous public reads, cookie-authenticated creator requests, and privileged server operations (`service_role`).

---

## 1. Client Wrapper Inventory

| Helper Module | Runtime Boundary | Auth Key & Context | Intended Usage |
| :--- | :--- | :--- | :--- |
| `lib/supabase/public.ts` (`createPublicClient`) | Server-only (zero cookie dependency) | `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Public portfolio reads (`public_get_bio`, `public_list_bio_handles`, `public_list_bio_pages`), sitemap, Next.js static/dynamic rendering without cookie leaks |
| `lib/supabase/client.ts` (`createClient`) | Client components (`use client`) | `@supabase/ssr` `createBrowserClient` (`ANON_KEY`) | Creator interactive auth forms (`/signin`, `/signup`, `/onboarding`, Tiptap/client auth refresh) |
| `lib/supabase/server.ts` (`createClient`) | Server Components & Route Handlers | `@supabase/ssr` `createServerClient` (`ANON_KEY` + Next `cookies()`) | Authenticated creator workspace queries & user-session RPCs (`provision_bio_workspace`) under creator RLS |
| `lib/supabase/middleware.ts` (`updateSession`, via `proxy.ts`) | Next.js Edge/Proxy request boundary | `ANON_KEY` for `/dashboard`, `/onboarding`; cookie-presence check for `/admin` | Refreshes creator sessions; redirects unauthenticated `/dashboard` or `/onboarding` traffic to `/signin` and `/admin/*` traffic without cookie to `/admin/login` |
| `lib/supabase/admin.ts` (`createAdminClient`) | `"server-only"` Server Components, API routes & cron jobs | `SUPABASE_SERVICE_ROLE_KEY` (`persistSession: false`, `autoRefreshToken: false`) | Privileged ops after server-side guards (`requireWorkspaceAccess`, `requireAdminPermission`, cron bearer auth, signed webhooks) |

---

## 2. Canonical Type System Synchronization (`S06`, `S29`)

- **Single Canonical Definition:** [src/types/database.types.ts](file:///C:/Users/vikas/AI-Product-OS/Projects/Biolio/web/src/types/database.types.ts) holds the full `Database` interface (including updated `admin_sessions.last_seen_at`).
- **Compat Re-Export:** [types/database.types.ts](file:///C:/Users/vikas/AI-Product-OS/Projects/Biolio/web/types/database.types.ts) was converted from a stale duplicate file into `export type * from "../src/types/database.types";`.
- **Generic Compatibility Bridge:** Because `@supabase/ssr@0.5.2` uses a 3-type-parameter `SupabaseClient` signature while `@supabase/supabase-js@2.118.0` uses a 5-parameter generic, `lib/supabase/client.ts` and `lib/supabase/server.ts` perform the single documented `TypedSupabaseClient` bridge cast at client construction rather than scattering `as never` across call sites.
- **Unsafe Cast Removal:** Removed `as never` / `createClient as any` workarounds across `36` verified files covering admin routes/pages, billing routes, cron jobs, webhooks, automation routes, public bio delivery, sitemap, analytics, and account export/delete endpoints.
- **Route Type Verification:** Updated `package.json` `"typecheck"` script from `"tsc --noEmit"` to `"next typegen && tsc --noEmit"` so `.next/types/routes.d.ts` (`RouteContext`) validates cleanly on fresh checkouts and CI.

---

## 3. Private Schema Access Without Exposing `private_integrations`

Supabase PostgREST rejects `.from("private_integrations.table")` calls unless non-public schemas are explicitly exposed via API settings (which would widen attack surface). Instead:
- `private_integrations.instagram_credentials` and `private_integrations.job_queue` remain unexposed over PostgREST with `deny_all_client_access` RLS.
- `app/api/instagram/{callback,disconnect}/route.ts`, `app/api/jobs/refresh-tokens/route.ts`, and `app/api/account/delete/route.ts` invoke `SECURITY DEFINER` RPCs (`upsert_instagram_credentials`, `get_instagram_credentials`, `delete_instagram_credentials`), granted exclusively to `service_role`.
