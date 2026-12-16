# Biolio V1.0 — Product Scope

Biolio is a creator digital identity and portfolio platform built around three isolated surfaces: public marketing and published creator websites, authenticated creator workspaces, and an independent single-founder admin console.

## Active Release Scope (Biolio Bio V1.0)

### 1. Public Marketing Experience
- Landing page (`/`), portfolio overview (`/bio`), template gallery (`/templates`, `/templates/sunday-studio`), free portfolio pilot info (`/pricing`), FAQ (`/faq`), legal & contact pages (`/privacy`, `/terms`, `/refunds`, `/contact`).
- Public marketing copy reflects active Biolio Bio portfolio workflows without advertising unavailable automation or live subscription checkout.

### 2. Creator Authentication & Lifecycle
- Email/password sign-up, email confirmation & resend, Google OAuth PKCE callback (`/auth/callback`), sign-in (`/signin`), sign-out (`/auth/signout`), password recovery (`/forgot-password`, `/auth/reset-password`), TOTP two-factor authentication (`/auth/mfa`, single-use backup recovery codes), and protected session routing.
- In-workspace settings (`/dashboard/settings`) covering password changes, TOTP authenticator setup/recovery management, DPDP account data export (`POST /api/account/export`), multi-workspace-safe account closure & anonymization (`POST /api/account/delete`), and stalled deletion lease recovery (`GET /api/jobs/reconcile`).

### 3. Multi-Product Access, Workspaces & Team Collaboration (`BioLink` + `InstaDM`)
- Unified Product Switcher in `/dashboard` separating personal BioLink portfolios (`primary_bio_workspace_id`, `workspace_kind = 'personal'`) from InstaDM workspaces (`workspace_kind = 'team'` or `'personal'`).
- Multi-workspace creation, validated workspace switching, renaming, team workspace closure (`workspace_kind = 'team'`), safe leave/ownership transfer, last-owner protection, Owner/Admin/Member RBAC matrix, and email-verified `/invite/[token]` team invitations.
- Explicit operating mode policy (`DISABLED` | `SANDBOX` | `LIVE`), global kill switch precedence, and admin per-workspace InstaDM pause isolation without affecting published BioLink websites.

### 4. Onboarding & Personal Workspace Provisioning
- Unique handle availability check (`POST /api/bio/handle/check`) with reserved handle protection (`^[a-z0-9][a-z0-9_-]{2,29}$`).
- Atomic personal workspace provisioning (`/onboarding`), template selection, and duplicate personal Bio protection (invited InstaDM-only team members may still claim one personal BioLink workspace).

### 4. Creator Dashboard & Website Studio
- Dashboard overview (`/dashboard`) showing publication status, live URL copy/open controls, template label, setup checklist, real content/media/inquiry summaries, and analytics.
- Website Studio (`/dashboard/bio`) editing profile identity, avatar/cover media, bio story, social & custom links, portfolio projects, gallery items, external video URLs, collaborations, section visibility/ordering, theme tokens, and template switching across three curated designs:
  - **Sunday Studio**
  - **Night Signal**
  - **Sticker Club**
- Draft revision concurrency protection, atomic Studio persistence (`GET`/`POST /api/bio/studio`), live preview isolation, publish, republish, and unpublish.

### 5. Journal / Blog CMS
- Rich-text article authoring in `/dashboard/content` powered by Tiptap (`immediatelyRender: false`).
- Managed inline/cover media references, reading time estimation, slug validation, draft/published state control, and server-side HTML XSS sanitization ([lib/server/sanitize/html.ts](../lib/server/sanitize/html.ts)).

### 6. Cloudinary Media Library
- Dashboard library (`/dashboard/media`) enforcing image-only managed uploads (`jpg`, `jpeg`, `png`, `webp`, `avif`, max 10 MB; videos remain external links).
- Signed reservations (`POST /api/media/cloudinary/sign`), post-upload verification (`POST /api/media/cloudinary/finalize`), authenticated delivery proxy (`GET /api/media/assets/[id]`), reference-protected retirement (`DELETE /api/media/assets/[id]`), and scheduled expired-upload cleanup (`GET /api/jobs/purge`).

### 7. Public Creator Websites, Inquiries & Analytics
- Cookie-free public sites (`/[handle]`, `/[handle]/work/[id]`, `/[handle]/blog/[slug]`), outbound link tracking (`/r/[token]`), escaped SEO JSON-LD (`safeJsonLd`), and automatic dynamic sitemap (`app/sitemap.ts`).
- Public contact form (`POST /api/bio/contact`) with honeypot & rate limiting, creator lead inbox (`/dashboard/inquiries`, `/api/bio/inquiries`) with search, pagination, status management, and `mailto:` handoff clarity.
- Real Postgres analytics (`/dashboard/analytics`, `get_bio_analytics`, UTC midnight boundaries) tracking page views, link clicks, blog views, and inquiry metrics without fabricated numbers.

### 8. Single-Founder Admin Console
- Isolated operator console (`/admin/*`) supporting workspace inspection (`/admin/workspaces`), user account management (`/admin/users`), website moderation (`/admin/moderation`), feature flags (`/admin/flags`), platform settings (`/admin/settings`), system health (`/admin/health`), immutable audit logs (`/admin/audit`), and historical financial ledgers (`/admin/billing`, `/admin/coupons`).

## Paused / Deferred Features & Permanent Exclusions

- **Live Instagram Automation & Meta Production Webhook Dispatch:** Paused (`CREATOR_PILOT.automationPaused = true`, `isAutomationProductLocked: true` in [lib/entitlements.ts](../lib/entitlements.ts), `feature.instagram_webhook_ingestion_enabled = false`, `feature.instagram_automation_enabled = false`). While InstaDM Phase 3 workspaces, team RBAC, invitations, TOTP MFA, Phase 4 OAuth/account connections/sandbox simulator, and Phase 5 webhook handshake (`GET /api/webhooks/instagram`), raw-body HMAC verification, canonical normalization, atomic deduplication, persistent PG queues, and webhook/queue diagnostics UI are implemented and verified locally, live webhook ingestion and live outbound Meta dispatch stay locked until Phase 6 rule execution, Phase 7 delivery state machine, and launch unlock complete.
- **Commercial Subscriptions & Razorpay Checkout:** Paused during the free portfolio pilot; existing payment and refund records remain viewable for historical transparency without active checkout processing.
- **Permanent Exclusions:** No NFC hardware cards, no `.VCF` cards, no QR physical cards, and zero LLM dependency in deterministic automation matchers.
