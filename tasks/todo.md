# Biolio Enterprise Product — Phase Task List

## Phase 0 — Stabilize the existing product

- [x] 1. Remove the Admin Console link from creator navigation.
- [x] 2. Verify admin routes reject creator sessions. Production smoke: a creator-cookie-shaped request redirects `/admin` to `/admin/login`; `/api/admin/ops` returns 401.
- [x] 3. Verify public routes work without authentication. Public reads now use the narrowly-scoped `public_get_bio` published-snapshot RPC; anonymous table reads remain denied. The connected database currently has no eligible published handles, so public creator content still needs a seeded-account smoke.
- [x] 4. Establish the current database migration state. Remote history has 14 entries, including the additive Phase 1 migration. Local migrations 008–016 remain unrecorded remotely even though later schema objects exist; none were replayed.
- [x] 5. Audit creator API tenant scope. Creator routes derive workspace from verified membership; resource reads/writes are workspace-bound, and auth/entitlement lookup errors now fail closed.
- [x] 6. Remove misleading or unsupported admin dashboard metrics. Removed the fabricated chart and subsystem status claims; query failures display as unavailable.
- [x] 7. Freeze Instagram automation during Biolio Bio work. No automation product behavior was changed in this phase.

**Exit criteria:** Three distinct experiences work without access leakage.

## Phase 1 — Complete Biolio Bio

- [x] 8. Finalize creator dashboard navigation. Creator navigation is mobile-aware and has no Admin Console entry point.
- [x] 9. Offer Sunday Studio, Night Signal and Sticker Club in the gallery and editor. Existing published sites resolve their saved design into this collection.
- [x] 10. Complete the editor and publication workflow with atomic persistence, draft-version conflict checks and published snapshots.
- [x] 11. Complete image-only upload workflow with workspace-owned, finalized Cloudinary assets.
- [x] 12. Complete external video URL management; public embeds are normalized for supported providers and uploaded video files are not accepted.
- [x] 13. Implement profile, links, portfolio and collaboration editing with stable database IDs and workspace ownership checks.
- [x] 14. Complete blog/Tiptap validation, sanitization, persistence and published snapshot refresh.
- [x] 15. Complete public contact form visibility checks and creator inbox persistence/listing.
- [x] 16. Add published-only metadata, canonical/social previews, robots and sitemap routes.
- [x] 17. Complete responsive public layouts and mobile dashboard navigation.

**Phase 1 verification:** `pnpm typecheck`, `pnpm lint` and `pnpm build` pass. The connected Supabase project currently returns no eligible published creator handles, and no active creator session/provider upload credentials were available for a live publish/contact/Cloudinary round trip. Unauthenticated smoke verified `robots.txt`, `sitemap.xml`, and the `/dashboard` sign-in redirect. Dynamic unknown handles use Next's streamed not-found response (`200` with `noindex`), as documented for Cache Components. Code implementation is complete; final live creator acceptance remains pending.

**Exit criteria:** Implementation complete. Live end-to-end acceptance remains pending a published creator account and configured Cloudinary credentials; public content rendering is implemented against the published-only RPC.

## Phase 2 — Complete creator growth and monetization

- [x] 18. Verify real analytics and metric definitions. Profile views, link clicks, blog views, inquiries, and privacy-preserving visitor-days come from Supabase. Device and referrer breakdowns now count profile visits rather than all event rows; labels distinguish visitor-days and clicks per 100 views.
- [x] 19. Complete plans and entitlement configuration. Verified the live catalog's Creator and Pro Bio plans, prices, effective dates, and JSON entitlements. Checkout prices and plan versions are resolved from this catalog on the server.
- [x] 20. Complete checkout and payment verification. Checkout requests are idempotent by exact plan/term/coupon fingerprint; unresolved orders are reused; a database partial unique index allows only one pending checkout per workspace; only verified Razorpay webhooks or authenticated Razorpay API reconciliation can project payment and access. Order, amount, currency, coupon, and plan version are checked atomically.
- [x] 21. Resolve one-time versus recurring billing policy. Monthly and annual plans are prepaid terms with no automatic charge. Additional purchases queue after currently paid access instead of shortening it.
- [x] 22. Complete invoices and payment history. Captures create durable payment-ledger entries and receipt numbers; the creator dashboard shows payment attempts, collected/refunded totals, and provider refund state. GST/tax invoices are not claimed because merchant tax identity/rates are not configured.
- [x] 23. Complete subscription cancellation and expiration. Workspace owners/admins can save a no-renew preference with an atomic audit row; a server-only reconciliation RPC expires prepaid terms and reprojects entitlements.
- [x] 24. Build reconciliation and refund workflows. The authenticated cron path verifies Razorpay payment state and invokes the same atomic ledger projection as webhooks. Signed refund-created/processed/failed events are idempotently recorded and partial/full refund totals are reconciled; platform-admin refund initiation remains in Phase 3.

**Exit criteria:** Implementation is complete. Live purchase/refund acceptance remains pending Razorpay test credentials and a configured webhook; the current `.env.local` has no Razorpay key ID, key secret, or webhook secret. Configure `CRON_SECRET` in Vercel before the new 15-minute reconciliation schedule runs; it is absent from the current `.env.local`. A test-mode capture and refund replay must be run before production billing is enabled.

## Phase 3 — Enterprise Admin Console

- [x] 25. Complete administrator identity and role management. Admin-only identities use assigned, MFA-required roles; assignment and revocation are audited, prevent self-escalation, and require the actor to hold the target role's permissions.
- [x] 26. Implement granular permission enforcement. Admin pages and API routes check scoped permissions on the server; role and identity mutation RPCs are service-role-only and repeat authorization checks in the database.
- [x] 27. Complete creator and workspace management. Admins with the matching capabilities can search/suspend/reactivate creator accounts and review/suspend workspaces; status changes require a reason and are audited.
- [x] 28. Build website and content moderation. Reported published Bio content can be reviewed and moderated through the separate admin queue.
- [x] 29. Build payment, subscription and refund modules. Billing views use payment ledger data; refund initiation is Razorpay-only, reservation is idempotent, and signed provider events finalize state.
- [x] 30. Build promotion and coupon management. Campaign and code creation, enable/disable, and audit writes are performed atomically; codes are shown only at creation.
- [x] 31. Complete feature flags and platform settings. Only supported Bio signup and publish controls are editable; Instagram dispatch controls remain frozen and excluded.
- [x] 32. Complete audit and security history. Admin actions, security events, and hashed sign-in attempts are presented with failure states instead of fabricated completeness claims.
- [x] 33. Add real system health and queue monitoring. Admin health data comes from database/queue/webhook snapshots and is filtered by the viewer's permissions.
- [x] 34. Implement step-up verification for privileged operations. High-risk permissions require a recent password plus TOTP check; MFA attempts are rate-limited and recorded.

**Phase 3 verification:** Supabase role/permission assignments and service-role-only RPC grants were inspected live. `admin_mfa_factors` has RLS enabled and no `anon`/`authenticated` table access. The workspace signup policy migration is applied. The configured root bootstrap email is not yet a Supabase Auth user; first bootstrap login and MFA enrollment are required before an admin UI smoke. Live Razorpay refund acceptance still requires provider test credentials and a webhook secret.

**Exit criteria:** Every admin role has only its assigned capabilities, enforced on the server and recorded in the audit trail.

## Phase 4 — Production assurance

- [x] 35. RLS isolation tests. A rollback-only live Supabase test checks two existing creators' workspace, membership, profile and published/draft visibility, and inserts reversible paired rows for media, links, gallery, collaborations, blogs, inquiries, analytics, subscriptions, payments and checkout sessions. Each owner sees its own test rows and zero from the other owner.
- [ ] 36. Authentication and authorization penetration tests.
- [ ] 37. Billing and webhook replay tests.
- [x] 38. Media ownership tests. Live RLS checks prove each creator sees only their own synthetic Cloudinary metadata; static contract checks cover signed upload scope, server-side Cloudinary verification, image-only formats and uploader/workspace binding.
- [ ] 39. Public caching and publication tests.
- [ ] 40. Performance and accessibility tests.
- [x] 41. GitHub Actions CI workflow added with immutable action pins, least-privilege contents access, production dependency audit, lint, type check, contract tests and build. The workflow has not run on GitHub yet; branch protection still needs configuration.
- [ ] 42. Backup and restore verification.
- [ ] 43. Monitoring and incident response.

**Phase 4 progress:** The full local quality suite passes. Unauthenticated creator and admin APIs return 401; an invalid Razorpay signature returns 401 before persistence; live anonymous access to private workspace data is denied. The production browser smoke found zero console errors and no horizontal overflow at desktop/mobile sizes; the creator page and admin console still need authenticated, content-backed accessibility/performance review. Valid Razorpay replay, a published-handle/cache smoke, isolated restore, alert setup, GitHub execution/branch protection and admin bootstrap remain open because they require credentials, accounts, or external platform configuration.

**Exit criteria:** Build, tests, security controls, integrations, database recovery and deployment checks are verified.
