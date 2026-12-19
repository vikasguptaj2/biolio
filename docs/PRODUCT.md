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

### 8. Biolio InstaDM Product Experience (`feature/instadm-conversa` — Sandbox Verified)
- **Overview & Navigation:** Atelier creator workspace shell (`/dashboard/automation`) with sidebar grouping (`Overview`, `Automations`, `Inbox`, `Content`, `Accounts`, `Contacts`, `Activity`, `Analytics`, `Settings`, `Workspaces`, `Team`, `Integrations`), bilingual `EN`/`ES` switcher persisted via `PATCH /api/creator/preferences` into `user_profiles.locale`, operating mode/killswitch banners, and interactive onboarding checklist.
- **Automations & Visual Builder:** Searchable/sortable automation rules table (`/dashboard/automation/automations`), sticky two-column visual builder (`/automations/new`, `/automations/[id]`), live Unicode keyword tester, dynamic `{username}` / `@handle` DM phone preview, client-side validation summaries, immutable version history, and copyable `/l/[slug]` tracked links.
- **Standalone Inbox & Content Picker:** Two-pane DM Inbox (`/dashboard/automation/inbox`) supporting connected channel switching, thread search, Sandbox reply persistence, and Meta 24h `MESSAGING_WINDOW_CLOSED` / `CHANNEL_NEEDS_REAUTH` warnings; Content hub (`/dashboard/automation/content`) uniting Instagram media (`Create automation` `?postId=` prefill) and Buffer Scheduled/Sent posts with linked automation badges.
- **Contacts CRM, Activity Monitor, Analytics & Workspace Audit:** Contacts table (`/dashboard/automation/contacts`) with `@`-normalized search, follower badges, slide-over delivery history drawer, and `?contactId=` Activity timeline deep-linking (`/dashboard/automation/activity`); filterable Analytics dashboard (`/dashboard/automation/analytics`, `7d`/`30d`/`90d` + channel filters); and Workspace Settings (`/dashboard/automation/settings`) with workspace renaming, Buffer status summary, bilingual (`EN`/`ES`) operational notification preferences (`/api/instadm/settings/notifications`), and cursor-paginated RBAC Audit Log (`audit.read`).

### 9. Single-Founder Admin Console
- Isolated operator console (`/admin/*`) supporting InstaDM operational supervision & manual maintenance tasks (`/admin/instadm`), workspace inspection (`/admin/workspaces`), user account management (`/admin/users`), website moderation (`/admin/moderation`), feature flags (`/admin/flags`), platform settings & secret-free readiness diagnostics (`/admin/settings`), system health (`/admin/health`), immutable audit logs (`/admin/audit`), and historical financial ledgers (`/admin/billing`, `/admin/coupons`).

## Paused / Deferred Features & Permanent Exclusions

- **Live Instagram Automation & Meta Production Webhook Dispatch:** Paused (`CREATOR_PILOT.automationPaused = true`, `isAutomationProductLocked: true` in [lib/entitlements.ts](../lib/entitlements.ts), `feature.instagram_webhook_ingestion_enabled = false`, `feature.instagram_automation_enabled = false`). The full Phase 3–9 InstaDM creator and platform operations stack (workspaces, RBAC, MFA, OAuth/accounts, PostgreSQL Sandbox Simulator, webhook ingestion/queues, Phase 6 automation engine, Phase 7 reliable outbound worker & recovery, Phase 8 creator dashboard/EN-ES UI, and Phase 9 maintenance orchestrator, admin supervision, isolated media, bilingual alerts & DPDP retention) is built and verified in local Sandbox mode while live Meta production messaging remains fail-closed paused until launch approval.
- **Commercial Subscriptions & Razorpay Checkout:** Paused during the free portfolio pilot; existing payment and refund records remain viewable for historical transparency without active checkout processing.
- **Permanent Exclusions:** No NFC hardware cards, no `.VCF` cards, no QR physical cards, and zero LLM dependency in deterministic automation matchers.
