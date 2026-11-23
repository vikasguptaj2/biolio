# Biolio Enterprise Access and End-to-End Product Plan

## Goal

Biolio has three clearly separated audiences:

1. **Visitors** browse published creator websites without creating an account.
2. **Creators** sign in to manage only their creator workspace and subscription.
3. **Biolio operators** use a separate, unlinked Super Admin control center to support the platform.

The creator dashboard must never advertise or inherit the platform Admin Console. Authorization must be enforced in server routes and Supabase policies, not by hiding buttons alone.

## Role and access matrix

| Persona | Identity and entry | Allowed access | Explicitly excluded |
|---|---|---|---|
| **Visitor** | No account; opens a public creator URL | View published profile, links, portfolio images, linked videos, collaborations and published articles; submit a rate-limited inquiry; open or share the public URL | Drafts, creator dashboard, private inquiries, analytics, billing, account data, uploads, and admin tools |
| **Creator owner** | Supabase Auth using Google or verified email/password; creator onboarding | Manage their own profile, handle, website sections, links, images, video URLs, blog, inquiries, SEO, analytics, settings, plan, invoices and cancellation | Other workspaces, platform-wide user/payment data, feature flags, platform settings, Super Admin actions |
| **Creator workspace editor/admin** | Optional workspace membership, scoped to one workspace | Editor: content and portfolio. Workspace admin: operational workspace management if team access is enabled | Platform administration; owner-only account closure or ownership transfer. A workspace role named `admin` is never a Super Admin role |
| **Biolio Super Admin** | Separate operator login and isolated `__Host-biolio_admin` session | Platform-wide user/workspace lookup, moderation, subscription/payment operations, plan and coupon management, system settings/feature flags, audit and support workflows | Creator dashboard access by default; direct card data; unaudited impersonation or mutations |

### Authentication rules

- Public browsing and contact submission do not require a visitor account.
- Creator sign-up and sign-in support the user-requested Google and email/password methods. Email/password accounts require verified email, secure password reset, rate limits, and Supabase Auth session handling.
- Creator identity uses Supabase Auth. Platform operators use the separate admin session store and cookie. The two session types never grant each other's privileges.
- Admin credentials are provisioned through server-side environment/secret management, with a password hash. Never ship a fixed password or secret in source code or the browser.
- `/admin/login` stays unlinked from the marketing site, sign-in form, and creator dashboard. Hiding the entry point is a UX boundary; server authorization remains mandatory.

## User journeys

### Visitor journey

1. Arrive from search, social media, or a shared creator URL.
2. Read the creator's current published snapshot. Draft, suspended, and unpublished sites return not-found/unavailable responses.
3. Follow links, view portfolio images, watch provider-hosted video links, read published articles, and view collaborations.
4. Optionally submit an inquiry with abuse controls. The public API resolves the creator from the public handle; the browser cannot choose an arbitrary workspace ID.
5. Leave without signup, login, or an account dashboard.

### Creator journey

1. Create/sign in using Google OAuth or verified email/password.
2. Complete onboarding, claim a unique handle, and create the creator workspace.
3. Build the public site: identity, sections, links, image uploads, externally hosted video URLs, portfolio, collaborations, blog, contact, SEO and style.
4. Preview privately, publish an immutable snapshot, and share the URL.
5. Manage inquiries and real analytics from the authenticated dashboard.
6. Choose a plan and complete Razorpay checkout. Features unlock only after verified provider events update the subscription and entitlements.
7. View payment history/invoices, update plan, or schedule cancellation. Account and billing actions are restricted to the workspace owner (or the explicitly approved billing role).

### Super Admin journey

1. Navigate directly to the unlinked operator login and authenticate through the separate admin mechanism.
2. Use a least-privilege operator console for user/workspace support, moderation, plan/subscription/payment review, coupons, operational settings and audit logs.
3. For a sensitive mutation, re-authenticate (step-up), provide a reason, use a server-side allowlisted operation, and write an immutable audit record.
4. Sign out and revoke the isolated admin session. Admin actions never rely on a creator cookie or browser-supplied role.

## Route and service boundaries

| Surface | Access policy |
|---|---|
| `/`, `/pricing`, `/templates`, `/:handle`, `/:handle/blog/:slug`, `/r/:token` | Public. Public creator reads expose published, non-moderated content only. |
| `/api/bio/contact`, public handle availability | Public with server-side validation, rate limits, abuse controls and no arbitrary workspace targeting. |
| `/signin`, `/signup`, `/forgot-password`, `/auth/*` | Public auth entry/callbacks. Redirect destinations are allowlisted. |
| `/onboarding` | Authenticated creator with no completed workspace; server provisions ownership atomically. |
| `/dashboard/*` | Authenticated active workspace member; every API enforces workspace membership, role, account status and plan entitlement. |
| `/api/billing/*` | Authenticated workspace owner/billing role; server reads plan price and workspace from trusted data. Never trusts client amount or workspace ID. |
| `/api/webhooks/razorpay` | Provider-only ingress. Verify HMAC on the raw body, validate event and amount, deduplicate, reconcile state idempotently. No browser session. |
| `/admin/login`, `/admin/*`, `/api/admin/*` | Separate Super Admin session only. Admin pages and operations stay unlinked from public/creator UI and enforce authorization server-side. |
| `/api/media/*` | Authenticated workspace member; signed upload, allowed type/size/purpose, Cloudinary metadata verification, tenant ownership and entitlement checks. Video remains link-only. |

## Razorpay payment lifecycle

1. Creator selects a live plan and billing interval from the canonical `billing_plans` catalogue.
2. Server authenticates the workspace owner/billing role, loads the price and entitlement version from Supabase, applies any coupon server-side, and creates a pending checkout with an idempotency key.
3. Server creates the Razorpay order and returns only the order ID, amount, currency, and public key ID. Sensitive provider secrets remain server-side.
4. Browser opens Razorpay Checkout. Client callback is only a user experience signal; it does not grant entitlements.
5. Razorpay webhook is verified against the unmodified raw payload. A unique provider event ID prevents replay and duplicate processing.
6. Server validates the provider order/payment against the pending checkout, including amount, currency, workspace, plan and current state.
7. A transaction/RPC records payment and subscription state, projects entitlements, marks checkout complete, and writes an audit/event record. UI reads the resulting state from the server.
8. Failure, timeout, duplicate, out-of-order, refund, chargeback and renewal events are handled idempotently with retry/reconciliation paths. Entitlements change only from verified state transitions.
9. Creator sees payment history and invoices. Super Admin sees platform-wide financial status and can issue an audited support action; card numbers/CVV are never stored or exposed.

## Enterprise security and data rules

- **UI:** navigation is persona-specific, but UI hiding is never treated as authorization.
- **API:** every private request authenticates and authorizes the exact workspace/resource. Platform Admin requests use `requireSuperAdmin`; creator requests use `requireWorkspaceAccess`.
- **Database:** RLS is the final tenant boundary. `anon` gets published public reads only; authenticated creators get only active member-workspace data. Service-role clients are server-only and called after authorization.
- **Identity:** do not overload `workspace_members.role = admin` as a platform-admin identity. Super Admin stays a separate principal and session.
- **Billing:** provider webhook is authoritative; client-supplied amounts and success callbacks are not. Financial mutations use idempotency and audit.
- **Admin operations:** require least privilege, step-up for high-risk changes, reason capture, immutable audit, and session revocation. Avoid impersonation; if later added, make it time-limited, read-only by default, consented where practical, and fully audited.
- **Privacy:** minimize PII in admin lists/logs, redact payment payloads, configure retention/deletion, and provide account export/deletion workflows.
- **Operations:** alert on webhook failures, failed payments, suspicious logins, admin changes, database/RLS errors, and upload failures. Back up and periodically restore-test production data.

## Current code alignment and known gaps

- Published public websites, creator dashboard, workspace-scoped guards, Razorpay checkout/webhook routes, Supabase RLS, Cloudinary image upload, and an isolated Super Admin session already exist in the project.
- The creator dashboard, creator sign-in page, and marketing footer previously exposed links to `/admin/login`; those links are now removed. The protected admin route remains available only by direct operator URL and its independent session checks.
- Current docs describe creator login as Google-only, while the user's earlier direct requirement asks for Google plus email/password. The target above follows the direct user request; auth implementation and authoritative security docs must be reconciled together before release.
- Existing workspace `owner/admin/editor` roles need an explicit policy decision for team invites and billing. Until team access is intentionally launched, the creator owner is the only normal creator-facing manager; platform Super Admin remains separate.
- Confirm production webhook, subscription lifecycle, payment-history/invoice, refund, and operational alert behavior against the live Razorpay account before describing payment as fully production-ready.
- Supabase remote migration history now has 14 entries: `000`–`007`, `017`–`019`, and the Phase 1 atomic studio migration (`20261118113738`). Local migrations `008`–`016` are still not recorded remotely although later schema objects exist; do not replay them until the divergence is reconciled.
- `requireWorkspaceAccess` now requires an active user profile, validates workspace roles, and returns a retryable denial when profile, membership, owner, workspace, or entitlement reads fail. Dashboard session context also fails closed on missing or erroring access data.
- Creator and blog public routes now use the cookie-free Supabase public client and `public_get_bio`, which exposes only the current published snapshot for a normal, active creator. Anonymous direct reads on `bio_profiles` and `bio_blog_posts` remain denied; sitemap listing uses a separate narrow public RPC. The connected project currently returns no eligible public handles, so a real creator-page smoke still needs a published fixture.
- Creator API ownership review covered account export/deletion, automation workflows, billing, Bio studio/inquiries, Instagram, and Cloudinary media. Routes use the server-resolved workspace; media ownership is checked against the workspace; webhook/cron handlers use provider or worker credentials. Bio studio profile and snapshot operations now also include explicit workspace predicates. Public inquiry and handle-check endpoints derive the creator server-side and do not accept arbitrary workspace IDs.
- Admin boundary smoke checks with a creator-cookie-shaped request returned a redirect from `/admin` to `/admin/login` and 401 from `/api/admin/ops`. Admin pages and APIs use the separate operator cookie/session table.
- The Admin overview now reports live database aggregates for users, workspaces, public websites and active-status subscription records. Failed queries render “Unavailable.” The static SVG adoption curve and unverified integration/health checklist were removed.
- The handle-check and contact endpoints now fail safely on oversized bodies or database failures in handle lookup, rate limiting and inquiry persistence.
- The Instagram automation scope is frozen; no Instagram automation product code was expanded or modified during Phase 0.
- Supabase Security Advisor was rerun after the Phase 1 migration. RLS is enabled on the inspected application and integration tables; five server-only tables have no policies and therefore deny access to non-bypass roles (including the frozen Instagram credential/queue tables). The advisor also reports intentionally callable public-read `SECURITY DEFINER` RPCs, other callable helpers that need a separate security review, leaked-password protection disabled, and 64 unindexed foreign keys. These were recorded as follow-up risks; no unrelated RLS/grant changes were made in Phase 1.
- Current Razorpay checkout creates one-time orders. Payment verification can project a prepaid term, and cancellation messaging says Biolio will not auto-charge again. Phase 2 must align plan labels, subscription status, cancellation, and expiry with that non-renewing behavior before launch.

## Ordered implementation plan

### Phase 0 — Stabilize the existing product (do first)

1. **Remove Admin Console link from creator navigation.** Completed: creator dashboard, sign-in and marketing footer have no operator link; admin routes remain independent.
2. **Verify admin routes reject creator sessions.** Check page layout, proxy, admin API guard, cookie separation and request-level denial.
3. **Verify public routes work without authentication.** Check public client, published-only profile/blog reads, contact and link routes, and no creator-cookie dependency.
4. **Establish current database migration state.** Reconcile local migrations and remote history/schema before any DDL.
5. **Audit every creator API for workspace ownership.** Validate role, membership, status, workspace/resource predicates and fail-closed database errors.
6. **Remove misleading or unsupported admin dashboard metrics.** Replace static charts and unverified “live/healthy” claims with real database-backed values or clear unavailable states.
7. **Freeze Instagram automation.** No product expansion or behavioral changes during Biolio Bio work; only urgent access/security fixes are in scope.

**Exit criteria:** Three distinct experiences work without access leakage.

### Phase 1 — Complete Biolio Bio (core product)

8. Finalize creator dashboard navigation.
9. Connect the three curated template renderers.
10. Complete website editor and publication workflow.
11. Complete image-only upload workflow.
12. Complete external video URL management.
13. Verify profile, links, portfolio and collaborations.
14. Complete blog and Tiptap publishing.
15. Complete contact forms and creator inbox.
16. Verify SEO, metadata and share previews.
17. Complete mobile and responsive layouts.

**Exit criteria:** A creator can build and publish a complete personal website; anyone can visit and share it without an account.

### Phase 2 — Complete creator growth and monetization

18. Verify real analytics and metric definitions.
19. Complete plans and entitlement configuration.
20. Complete checkout and payment verification.
21. Resolve one-time versus recurring billing policy.
22. Complete invoices and payment history.
23. Complete subscription cancellation and expiration.
24. Build reconciliation and refund workflows.

**Exit criteria:** A creator can purchase, use, manage and cancel a plan, with consistent payment and entitlement records.

### Phase 3 — Enterprise Admin Console

25. Complete administrator identity and role management.
26. Implement granular permission enforcement.
27. Complete creator and workspace management.
28. Build website and content moderation.
29. Build payment, subscription and refund modules.
30. Build promotion and coupon management.
31. Complete feature flags and platform settings.
32. Complete audit and security history.
33. Add real system health and queue monitoring.
34. Implement step-up verification for privileged operations.

**Exit criteria:** Every admin role has only its assigned capabilities, enforced on the server and recorded in the audit trail.

### Phase 4 — Production assurance

35. RLS isolation tests.
36. Authentication and authorization penetration tests.
37. Billing and webhook replay tests.
38. Media ownership tests.
39. Public caching and publication tests.
40. Performance and accessibility tests.
41. GitHub Actions CI.
42. Backup and restore verification.
43. Monitoring and incident response.

**Exit criteria:** Build, tests, security controls, integrations, database recovery and deployment checks are verified.

## Component-specific recommendations

| Existing component | Recommendation |
|---|---|
| `app/dashboard/layout.tsx` | Remove admin entry point; retain creator navigation. |
| `app/admin/layout.tsx` | Keep separate; implement permission-aware navigation. |
| `lib/admin-auth.ts` | Evolve the single Super Admin session into administrator identity and role management. |
| `app/api/admin/ops/route.ts` | Replace the broad action handler with permission-specific operations. |
| `lib/server/http/guard.ts` | Strengthen workspace selection and fail-closed database error handling. |
| `app/api/bio/studio/route.ts` | Preserve entity IDs and snapshots; verify atomic persistence. |
| `app/[handle]/page.tsx` | Keep public and published-only rendering. |
| `lib/server/blog/tiptap-server.ts` | Preserve Tiptap JSON and server sanitization. |
| `app/api/billing/*` | Preserve checkout foundations; finish the full billing lifecycle. |
| `app/admin/page.tsx` | Replace static charts and claimed health statuses with actual data. |
| `supabase/migrations/` | Use forward-only changes; never rewrite migration history destructively. |
| `app/api/instagram/*` | Freeze during current Bio development. |

## Phase checkpoints

- **Phase 0:** Three distinct experiences work without access leakage.
- **Phase 1:** Creators can build/publish their sites; public visitors need no account.
- **Phase 2:** Purchase, entitlement, billing history and cancellation state agree.
- **Phase 3:** Admin capabilities are least-privilege, server-enforced and audited.
- **Phase 4:** Build, security, integrations and operational recovery are verified.

## Risks and decisions

| Risk / decision | Impact | Planned response |
|---|---|---|
| Admin links confuse creators and disclose an operator entry | High trust and security impact | Remove from all customer-facing surfaces now; keep independent auth/guards |
| Email/password and Google auth docs disagree | High account/security impact | Follow the user's direct requirement; reconcile implementation, email verification, account linking, and docs in one phase |
| `admin` name collides between workspace and platform roles | High broken-access-control risk | Use explicit names in code/docs (`workspace_admin`, `super_admin`) or a distinct principal; test cross-boundary denial |
| Payment callback is mistaken for proof of payment | Financial loss | Treat signed, idempotent Razorpay webhook + server reconciliation as authority |
| Workspace team/billing permissions are unclear | Tenant/account ownership risk | Default owner-only billing; keep team invites disabled until permission decision is implemented |
| Live Supabase has direct dashboard changes | Migration drift risk | Inspect live schema/policies before any DDL; use additive migrations and verify deployed RLS before writing |

## Phase 1 implementation status

- Creator editor, three portfolio templates, image-only media ownership, external-video links, atomic save/publish, Tiptap blog publishing, public contact/inbox, metadata, sitemap/robots and responsive navigation are implemented.
- Additive migration `020_public_bio_and_atomic_studio.sql` is applied to Supabase. It adds the service-role-only transaction RPC and narrow public handle-list RPC without changing the user's RLS rules or exposing anonymous table reads.
- `pnpm typecheck`, `pnpm lint` and `pnpm build` pass. The current build renders dashboard routes with partial prerendering and does not reproduce the reported unstable `Date.now()` blocking error. Dynamic not-found pages use Next's documented streamed `200` plus `noindex` behavior; the connected database has no published profile to verify a successful creator page end to end.
- Live acceptance is not signed off: the connected database has no eligible published creator handles, and a logged-in creator session plus Cloudinary upload credentials were not available to run an end-to-end publish/contact/media round trip.

## Plan scope

This plan follows the user's requested five phases. Phase 0 tasks 1–7 have been completed and verified by regression checks, live policy inspection, and production HTTP smoke checks. Phase 1 is next; all later tasks remain open until their acceptance criteria are verified. Instagram automation remains frozen while Biolio Bio work proceeds.
