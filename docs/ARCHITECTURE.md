# Biolio V1.0 — Architecture

Biolio enforces defense in depth across Next.js App Router, server domain modules (`lib/server/*`), and PostgreSQL 17 (RLS, composite foreign keys, triggers, and `SECURITY DEFINER` / `INVOKER` stored procedures).

## 1. Three Isolated Experiences & Guards

| Surface | Entry / Matcher | Session / Auth Mechanism | Client Access Rule |
| :--- | :--- | :--- | :--- |
| Public Marketing & Creator Websites | `/`, `/[handle]`, `/[handle]/work/[id]`, `/[handle]/blog/[slug]`, `/r/[token]`, `/api/bio/contact`, `/api/bio/handle/check` | Cookie-free `createPublicClient()` / scoped `public_get_bio` & `public_list_bio_pages` RPCs | Never exposes unpublished drafts, suspended accounts, or private tables |
| Authenticated Creator Workspace | `/onboarding`, `/dashboard/*`, `/api/bio/*`, `/api/media/*`, `/api/account/*` | Supabase Auth JWT (`getSessionContext` -> `getCachedCreatorSessionContext` / `resolveCreatorSessionContext`) in [lib/server/http/guard.ts](../lib/server/http/guard.ts) + `requireWorkspaceAccess` | `verifySameOrigin()` CSRF protection, active account check, single-workspace ownership, module lock enforcement |
| Single-Founder Admin Console | `/admin/*`, `/api/admin/*` | Independent HMAC-SHA256 cookie session (`__Host-biolio_admin` in prod / `biolio_admin_session` in dev) in [lib/admin-auth.ts](../lib/admin-auth.ts) backed by `public.admin_sessions` | Env scrypt hash check (`ADMIN_EMAIL` + `ADMIN_PASSWORD_HASH`), IP allowlist, `ADMIN_SESSION_EPOCH`, 8h absolute / 30m idle / 15m step-up TTL, active `super_admin` DB role verification |

## 2. Database Security & Tenancy Model

- **Multi-Tenant Composite Foreign Keys & RLS:** Application child tables scope rows to `workspace_id`, with Row Level Security enabled and default privileges revoked from `PUBLIC`, `anon`, and `authenticated`.
- **Exposed API Schemas:** Strictly limited to `public` (`max_rows = 1000` in [supabase/config.toml](../supabase/config.toml)). `private_integrations` is server-only and never exposed via PostgREST.
- **Account Status & Entitlements:**
  - `user_profiles` locks privilege/status mutations away from client updates.
  - `public.is_module_unlocked` runs as `SECURITY INVOKER` so caller identity governs checks.
  - `evaluateWorkspaceEntitlements` in [lib/entitlements.ts](../lib/entitlements.ts) grants active pilot access to Biolio Bio while keeping Instagram automation locked (`isAutomationProductLocked: true`, `igState: "locked"`).
- **Atomic Stored Procedures:** Workspace onboarding, Studio draft updates (`publish_bio_snapshot`), coupon/subscription historical functions, media reservations (`reserve_media_upload`), rate-limit consumption (`consume_rate_limit`), and deletion lease coordination (`claim_or_create_account_deletion`, `update_account_deletion_progress`, `complete_account_deletion`) run inside bounded Postgres functions with fixed `search_path`.
- **Generated Types:** Authoritative schema types live in [src/types/database.types.ts](../src/types/database.types.ts); [types/database.types.ts](../types/database.types.ts) re-exports them for tooling compatibility.

## 3. Publication, Rich Content & Sanitization

- **Published Snapshot Model:** Draft edits mutate normalized draft tables via atomic Studio persistence (`POST /api/bio/studio`). Publishing compiles a denormalized JSON snapshot in `bio_published_versions` with `is_published` gating so unpublished/archived/soft-hidden items and draft edits never leak to `/[handle]`.
- **HTML & JSON-LD Safety:** Tiptap JSON schemas are validated server-side, rich HTML passes through [lib/server/sanitize/html.ts](../lib/server/sanitize/html.ts) (entity-decoded URL allowlist, tag allowlist, `rel="noopener noreferrer"`), and structured metadata uses `safeJsonLd` ([lib/seo-jsonld.ts](../lib/seo-jsonld.ts)).

## 4. Cloudinary Authenticated Media Pipeline

1. **Reservation & Signing (`POST /api/media/cloudinary/sign`):** Validates image-only purpose (`avatar`, `cover`, `gallery`, `blog_cover`, `collab_logo`), reserves an hourly rate-limited ticket (`reserve_media_upload`), and returns an alphabetical HMAC-SHA256 Cloudinary signature for `type: "authenticated"` assets under `<prefix>/<workspaceId>/<purpose>/asset_<uuid>`.
2. **Verification & Finalization (`POST /api/media/cloudinary/finalize`):** Validates Cloudinary resource ownership, allowed image formats (`jpg,jpeg,png,webp,avif`), and 10 MB limit before recording finalized metadata in `media_assets`.
3. **Authenticated Delivery (`GET /api/media/assets/[id]`):** Serves finalized/published images server-side via signed Cloudinary URLs with `Cache-Control: private, no-store` — checking live published visibility for anonymous visitors or workspace editor membership for drafts, so unpublication or asset retirement revokes public access immediately.
4. **Reference Protection & Bounded Purge (`DELETE /api/media/assets/[id]`, `GET /api/jobs/purge`):** Assets referenced in live snapshots or active drafts cannot be deleted; unreferenced deletions track `pending_delete` until Cloudinary confirms removal. Cron purge processes bounded batches (`MEDIA_PURGE_BATCH_LIMIT`, max 50) within `MEDIA_PURGE_DEADLINE_MS` and preserves failed/deadline-skipped items for subsequent retries.

## 5. Account Closure Lease Fencing & Background Jobs

- **Deletion Closure (`POST /api/account/delete`) & Reconciliation (`GET /api/jobs/reconcile`):** Acquires an exclusive Postgres lease (`claimAccountDeletionLeaseWithDb`), unpublishes/anonymizes creator data and disables Supabase Auth (`authDisabled`), and releases stalled workflows safely (`409 DELETION_IN_PROGRESS` / `409 DELETION_LEASE_LOST` on fence expiration) so `/api/jobs/reconcile` completes interrupted closures idempotently.
- **Health Endpoints:** `/api/health` provides cookie-free, DB-free liveness; `/api/ready` verifies database connectivity and safe environment posture.
