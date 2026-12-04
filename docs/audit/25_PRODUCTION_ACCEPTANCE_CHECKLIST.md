# 25 — Production Acceptance Checklist (§25 Gate)

Every check below must pass with observed runtime evidence **before** changing Release Decision from `NOT READY` to `READY FOR PRODUCTION`:

## Critical Security & Access Gates (P0)
- [ ] `GET /nonexistent-handle` and `GET /[handle]/blog/nonexistent` return genuine **HTTP `404`** (zero soft-404 `200`). (`P0-06`)
- [ ] Legacy Edge Function `creator-api` (`verify_jwt: false`) is deactivated/secured; legacy `creator_pages` data disposition confirmed. (`P0-04`)
- [ ] `ADMIN_SUPER_PASSWORD` & plaintext master passwords purged from all `.env*` files; all secrets rotated cleanly. (`P0-02`)
- [ ] `ADMIN_IP_ALLOWLIST` + verified IP/UA binding enforced on both login AND active session/step-up requests. (`P1-01`)
- [ ] DPDP `POST /api/account/export` queries `subscriptions` cleanly and `POST /api/account/delete` purges `.schema("private_integrations").from("instagram_credentials")` cleanly. (`P0-05`)
- [ ] Supabase HaveIBeenPwned Leaked Password Protection enabled in Auth settings. (`P1-12`)

## Commercial & Billing Integrity Gates
- [ ] Duplicate `free` / `free_default` plans consolidated; free fallback sets `ig_state = 'locked'`; single `reserve_coupon_for_checkout` signature active. (`P0-03`)
- [ ] Admin promotion creation fixed-amount discount verified exact (`₹200` coupon = `20000` paise discount, no 100x multiplication); currency UI labels consistent (`INR ₹`). (`P0-01`)
- [ ] `/admin/billing` respects `actor.permissions.includes("billing.refund")` cleanly (`canRefund` not hardcoded `false`). (`P1-02`)
- [ ] Marketing, legal (`/privacy`, `/terms`, `/refunds`, `/contact`), and billing copy accurately reflect Biolio Bio scope (no discontinued NFC cards; accurate prepaid/pilot state). (`P2-03`)

## Admin Console & Database Gates
- [ ] `public.feature_flags` seeded and toggleable via `/admin/flags`. (`P1-03`)
- [ ] `admin_get_health_snapshot` counts `'dead_letter'` (and `'paused'`) accurately instead of `'failed'`. (`P1-06`)
- [ ] Supabase remote `schema_migrations` (`ainjrwbmsndsypbblqqo` / target prod DB) matches local `supabase/migrations/` with zero drift, `auth_rls_initplan` resolved, and duplicate `analytics_events` index removed. (`P1-04`, `P1-12`)
- [ ] Admin UI contrast fixed (`text-[#211b29]` headings on `/admin/coupons`, `/admin/flags`); TOTP MFA enrolled & active for real admin operator(s). (`P2-04`, `P2-10`)

## Core Biolio Bio Functional, UI, SEO & Performance Gates
- [ ] Template scope (`17` vs `3`) intentionally resolved and consistent across DB, UI, PRD, and automated tests. (`P1-05`)
- [ ] `NEXT_PUBLIC_SITE_URL` configured; `/robots.txt` and `/sitemap.xml` emit canonical HTTPS domain (`https://biolio.site`). (`P2-02`)
- [ ] Public footer removes `ainjrwbmsndsypbblqqo.supabase.co` link (`P2-01`).
- [ ] Conditional HTTPS headers stop localhost prefetch `ERR_SSL_PROTOCOL_ERROR`; `X-Powered-By` hidden (`poweredByHeader: false`). (`P1-07`)
- [ ] Public media delivery supports safe edge/browser caching & explicit moderation checks without bypassing unpublish revocation. (`P1-08`)
- [ ] Blog view analytics logs `blogPostId`; Tiptap editor uses workspace media modal; analytics CSV/JSON export & `/api/jobs/purge` cron verified. (`P1-09`, `P1-10`)
- [ ] Custom branded `not-found.tsx` and `error.tsx` boundaries deployed; auth form inputs pass Chromium label/autofill checks; handle regex (`3-30`) & `http:`/`https:` link alignment complete. (`P1-11`, `P2-05`, `P3-01`)
- [ ] Full Playwright E2E suite (anonymous public visitor, creator CRUD/upload/publish/inquiries/export, admin moderation/flags/refunds, negative cross-tenant isolation, `320px`–`1920px` visual suite) passing against isolated staging. (`P2-08`)
- [ ] `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build`, and `pnpm audit` all exit `0`. (`P2-08`)
