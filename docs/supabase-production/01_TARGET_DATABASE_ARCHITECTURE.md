# 01 — Target Database & Platform Architecture (`S01`)

Biolio uses Supabase PostgreSQL `17` (`17.11.0.003` on project `ainjrwbmsndsypbblqqo`, `ap-northeast-2`) as the single transactional database of record, orchestrated by Next.js 16 server routes, Server Components, and PostgreSQL `SECURITY DEFINER`/`INVOKER` RPCs.

---

## 1. Access Planes & Isolation Model

```
┌───────────────────────────┐   ┌───────────────────────────────┐   ┌───────────────────────────────┐
│ Public Visitors (Anon)    │   │ Authenticated Creators        │   │ Single Super Admin            │
│ /{handle}, /blog, /work   │   │ /dashboard/*, /onboarding     │   │ /admin/* (never creator UI)   │
└─────────────┬─────────────┘   └───────────────┬───────────────┘   └───────────────┬───────────────┘
              │                                 │                                   │
              ▼                                 ▼                                   ▼
   createPublicClient()              createServerClient()                 ADMIN_EMAIL + scrypt hash
   RPC: public_get_bio()             Supabase Auth JWT + RLS              HMAC-signed admin cookie +
   /api/bio/contact (guarded)        + workspace_members tenant gate      admin_sessions (IP/UA bound)
              │                                 │                                   │
              └────────────────────────┬────────┴───────────────────────────────────┘
                                       ▼
                     Next.js 16 Service & Authorization Layer
               (createAdminClient -> service_role, explicit guard helpers)
                                       │
         ┌─────────────────────────────┼─────────────────────────────┐
         ▼                             ▼                             ▼
┌─────────────────────┐      ┌─────────────────────┐       ┌──────────────────────┐
│ Supabase PostgreSQL │      │ Cloudinary          │       │ Razorpay & Meta      │
│ public (60 tables)  │      │ Signed uploads &    │       │ Payments / Webhooks  │
│ private_integrations│      │ media URLs only     │       │ (PAUSED in pilot)    │
│ auth / vault        │      │ (no Supabase bucket)│       │                      │
└─────────────────────┘      └─────────────────────┘       └──────────────────────┘
```

---

## 2. Schema Responsibilities

| Schema | Role & Access | Contents |
| :--- | :--- | :--- |
| **`public`** | PostgREST API schema; strict RLS + table/column `GRANT`s | Identity/workspaces, Bio Studio (`bio_*`), media metadata (`media_assets`), blog/portfolio/inquiries/analytics, billing/entitlements/coupons, enterprise admin RBAC/audit/flags, paused IG automation, legacy v0 tables, view `current_public_bio_sites` |
| **`private_integrations`** | Internal schema (`anon`/`authenticated` explicitly denied; accessed only via `service_role` RPCs) | `instagram_credentials`, `job_queue` |
| **`auth`** | Managed Supabase GoTrue authentication | `auth.users` (foreign-keyed by `user_profiles.id` & onboarding triggers) |
| **`vault` / `extensions`** | Supabase platform extensions | `pgcrypto`, `uuid-ossp`, `pg_stat_statements`, `supabase_vault` (`citext` remains in `public` due to live column types) |

---

## 3. End-to-End Dependency Trace (`Page -> API -> Service -> Client -> RPC/Table -> Policies`)

| User Surface / Page | Route / Server Entry | Guard / Domain Service | Supabase Client | DB RPCs & Tables | RLS / Grant Enforcement |
| :--- | :--- | :--- | :--- | :--- | :--- |
| Public Profile / Blog / Work (`/[handle]`, `/work/[id]`, `/blog/[slug]`) | `proxy.ts`, SSR RSC pages | `fetchPublicBioByHandle`, `resolvePublicBio` (`lib/server/bio/public.ts`), `after(() => recordAnalyticsEvent)` | `createPublicClient()` (`ANON_KEY`, zero cookies) + `createAdminClient()` (`analytics_events`) | `public_get_bio(p_handle)`, `analytics_events` | `public_get_bio` reads `current_public_bio_sites` + `handle_history`; `analytics_events` write strictly `service_role` |
| Outbound Tracked Link (`/r/[token]`) | `GET /r/[token]` | `isSafeDestinationUrl`, `after(() => recordAnalyticsEvent)` | `createAdminClient()` | `public_bio_link(p_token)`, `analytics_events` | `public_bio_link` executable by `service_role` only |
| Public Contact Inquiry (`/[handle]#contact`) | `POST /api/bio/contact` | `verifySameOrigin`, `feature.public_contact_inquiries` flag check, `resolveClientIp`, HMAC IP hash | `createAdminClient()` | `feature_flags`, `submit_bio_inquiry(...)`, `bio_contact_submissions` | `submit_bio_inquiry` `service_role`-only; serialized advisory locks + 5/15m rate limit |
| Creator Onboarding (`/onboarding`) | `OnboardingForm` | Supabase Auth cookie (`proxy.ts` -> `updateSession`) | `createClient()` (browser/server SSR JWT) | `check_creator_handle`, `provision_bio_workspace(...)` | `auth.uid()` binds creator ownership across `workspaces`, `workspace_members`, `bio_profiles`, `workspace_entitlements` |
| Bio Studio & Publish (`/dashboard/{bio,content,media}`) | `/api/bio/studio`, `/publication`, `/media/cloudinary/{sign,finalize}`, `/media/assets/[id]` | `verifySameOrigin`, `requireWorkspaceAccess(editor, bio)` (`.limit(2)` ambiguity check), Tiptap AST + `sanitizeHtml` | `createAdminClient()` after guard | `save_bio_studio`, `change_bio_publication`, `reserve_media_upload`, `media_assets`, `media_upload_intents` | Workspace tenant isolation + composite FK (`(bio_profile_id, workspace_id)`, `(media_asset_id, workspace_id)`) |
| Creator Inbox, Analytics & Account (`/dashboard/{inquiries,analytics,settings}`) | `/api/bio/inquiries`, `/api/account/{export,delete}`, `/api/jobs/purge` | `requireWorkspaceAccess` (`module: "none"` for DPDP export/delete) or `requireCronWorker` | `createClient()` (analytics) + `createAdminClient()` | `get_bio_analytics`, `bio_contact_submissions`, `purge_expired_analytics()`, `security_events`, `delete_instagram_credentials` | `get_bio_analytics` runs `SECURITY INVOKER` under creator RLS; `delete` anonymizes profile/workspace/auth identity |
| Single Super Admin (`/admin/*`) | `/api/admin/{auth,step-up,users,workspaces/*,moderation,flags,settings,promotions,billing,identities}` | `verifySameOrigin`, `resolveClientIp`, `ADMIN_IP_ALLOWLIST`, `requireAdminPermission` (`15m` step-up) | `createAdminClient()` | `consume_rate_limit`, `admin_sessions`, `admin_user_roles`, `admin_*` RPCs, `admin_audit_logs` | All `admin_*` RPCs restricted to `service_role`; `admin_sessions` & `admin_login_attempts` carry `deny_all_client_access` |

---

## 4. Product Scope Boundaries in Active Pilot (`lib/creator-pilot.ts`)

- **`Biolio Bio` (Active):** Creator onboarding (`/onboarding`), Bio Studio, `3` curated active templates (`sunday-studio`, `tokyo-cyber`, `brutalist-raw`), blog posts, gallery/video works, collaborations, Cloudinary uploads, contact inquiries, `/r/[token]` link clicks, and analytics.
- **Paid Billing (`salesPaused: true`):** Core billing/coupon/refund schema intact and reconciled (`free_default` Starter in `INR`); checkout/upgrade endpoints return `409 FEATURE_PAUSED`.
- **Instagram Automation (`automationPaused: true`):** Preserved and RLS/grant-hardened (`TO authenticated`, `WITH CHECK`, `ig_state = 'locked'`) without enabling triggers or dispatch flows.
