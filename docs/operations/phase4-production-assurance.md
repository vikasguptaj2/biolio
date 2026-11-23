# Phase 4 production assurance

This runbook records what has been checked and what still needs a real provider or isolated production copy. It does not authorize restoring, editing, or deleting the production project.

## Current verification

- The production build, lint, type check, and 38 Node contract tests pass locally.
- Live RLS checks ran in a rollback-only transaction as two separate authenticated workspace owners. Existing workspace, membership, user profile, and Bio profile visibility was checked; paired synthetic rows were inserted for media, links, gallery items, collaborations, blog posts, contact submissions, analytics, subscriptions, payments, and checkout sessions. Each owner could see its own test rows and zero from the other owner. The anonymous role had no `SELECT` privilege on private workspace or membership tables. The SQL is preserved in `supabase/tests/phase4_rls_isolation.sql`.
- Unauthenticated production-server requests returned 401 from creator studio, inquiries, media signing, and checkout APIs, and from admin operations, billing, identities, moderation, settings, users, workspace, MFA, and step-up APIs. The admin logout endpoint returned 200 without a session, as an idempotent logout should. A webhook request with a bad Razorpay signature returned 401 before event persistence.
- A Playwright smoke on the rebuilt production server found no console errors on reload, no horizontal overflow at 1280px or 390px, and no unnamed homepage buttons or links. `/dashboard` redirected to creator sign-in; `/admin` redirected to the isolated admin login. An unknown public handle returned a noindex 404 without a sign-in form. No eligible published handle exists for public creator-content testing.
- Five repeatable contract checks cover the admin route inventory, Cloudinary ownership and image-only constraints, Razorpay HMAC and event idempotency, CI quality gates, and RLS fixture coverage. GitHub has not run the new workflow yet.
- `admin_mfa_factors` has RLS enabled and no `anon` or `authenticated` table access. Admin mutation RPCs are executable by `service_role` only.
- Supabase security advisories currently include disabled leaked-password protection. Enable it in Supabase Auth settings before launch. The public published-Bio RPCs are intentionally callable anonymously; their SQL filters to active, published, normally moderated content.
- There is no active admin role or session in the connected database. The configured bootstrap email does not yet exist in Supabase Auth. The first successful bootstrap sign-in must create the dedicated admin identity, then complete authenticator enrollment before the admin UI can be smoke-tested.
- Razorpay test credentials and a webhook secret are not configured locally. Live checkout, refund, webhook replay, and reconciliation acceptance are still pending. Configure `CRON_SECRET` in Vercel before relying on the scheduled job drain and billing reconciliation.
- Full dependency audit found a high severity `picomatch` ReDoS advisory in ESLint and TypeScript development tooling. The advisory has no fixed package version. It is not in production dependencies and no website request reaches this glob parser; keep it under review and update when a fix is released. CI blocks high severity production dependency advisories.
- Supabase backup retention and a restore have not been verified. No development branch exists, and a restore of the production project would cause downtime and replace live data.

## Database isolation checks

For the current project, the rollback-only query set was run with the `authenticated` role and the test owners' JWT claim settings; its synthetic records were rolled back at the end. Repeat the same suite against a separate project or restore copy before expanding to non-reversible application flows. Do not commit test creator records into production.

Before release, verify each of these tables with two different workspace owners: `workspaces`, `workspace_members`, `user_profiles`, `bio_profiles`, `media_assets`, `bio_links`, `bio_gallery_items`, `bio_collaborations`, `bio_blog_posts`, and `bio_contact_submissions`. Compare visible row counts to the test owner's workspace; confirm every other tenant has zero visible rows. Also verify anonymous clients can only use the published Bio RPC and cannot read private tables.

## Backup and restore drill

1. In Supabase Dashboard, confirm the production plan, most recent database backup, retention window, and whether PITR is enabled.
2. Restore the selected backup into a new isolated project. Never use the production restore action for a drill.
3. Reapply or verify project settings that do not travel with a database copy, including Auth settings, API keys, Storage configuration, and deployed functions.
4. Verify migration history, RLS flags and policies, admin/RPC grants, representative workspace data, and application connectivity against the restored project.
5. Verify media independently. Database backups do not contain Supabase Storage objects; Biolio's portfolio media lives in Cloudinary and needs its own inventory and recovery check.
6. Record elapsed restore time, observed recovery point, missing configuration, and the run owner. Repeat after major schema or provider changes.

Supabase documents its [database backup and PITR behavior](https://supabase.com/docs/guides/platform/backups) and [restore to a new project](https://supabase.com/docs/guides/platform/clone-project). Database backups do not include Storage objects.

## Incident response

1. Confirm impact using `/api/ready`, `/api/health`, Vercel request logs, and Supabase database/Auth logs. Record the first observed time and affected creator/public routes.
2. Contain the affected path. For signup abuse, turn off `new_workspace_signups_enabled`; for a public-content policy incident, use the moderation queue. Turning off `public_bio_publishing_enabled` blocks new publishes but does not by itself remove already-published pages.
3. For suspected admin compromise, revoke the affected admin role and sessions, increment `ADMIN_SESSION_EPOCH`, rotate the session secret, and review the audit/security history.
4. For an uncertain payment or refund, check the Razorpay provider state and webhook/reconciliation records before retrying. Reuse the same idempotency key for a retry; do not hand-edit payment ledger rows.
5. For data loss, preserve the source project and restore into a new project first. Validate schema, RLS, Auth, media, and application access there before planning cutover.
6. Capture the timeline, scope, containment, recovery point, and follow-up controls in an incident record. Keep Instagram dispatch frozen throughout this Bio product phase.

## Still required before production sign-off

- Bootstrap and smoke-test an admin account with MFA.
- Enable leaked-password protection in Supabase Auth.
- Run Razorpay test-mode capture, duplicate webhook replay, refund replay, and reconciliation against provider credentials.
- Complete a restore drill in an isolated project and verify Cloudinary recovery separately.
- Define SLOs and alerts for public page availability, API errors, billing reconciliation lag, and queue backlog; the current health page is an operator view, not an alerting system.
- Configure GitHub branch protection so the CI status check is required before merge.
- Run browser-based keyboard, responsive, and accessibility checks on published creator pages and admin flows.
