# 01 — Target Database & Platform Architecture

Biolio uses Supabase PostgreSQL `17` (`17.11.0.003` on project `ainjrwbmsndsypbblqqo`, `ap-northeast-2`) as the single transactional database of record, orchestrated by Next.js 16 server routes, Server Components, and PostgreSQL `SECURITY DEFINER` RPCs.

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
| **`public`** | PostgREST API schema; strict RLS + table/column `GRANT`s | Identity/workspaces, Bio Studio (`bio_*`), media metadata (`media_assets`), blog/portfolio/inquiries/analytics, billing/entitlements/coupons, enterprise admin RBAC/audit/flags, paused IG automation, legacy v0 tables |
| **`private_integrations`** | Internal schema (`anon`/`authenticated` explicitly denied; accessed via `service_role` RPCs) | `instagram_credentials`, `job_queue` |
| **`auth`** | Managed Supabase GoTrue authentication | `auth.users` (foreign-keyed by `user_profiles.id` & internal onboarding triggers) |
| **`vault` / `extensions`** | Supabase platform extensions | `pgcrypto`, `uuid-ossp`, `pg_stat_statements`, `supabase_vault` (`citext` remains in `public` due to live columns) |

---

## 3. Product Scope Boundaries in Active Pilot

From `lib/creator-pilot.ts`:
- **`Biolio Bio` (Active):** Creator onboarding (`/onboarding`), Bio Studio (`save_bio_studio` / `publish_bio_snapshot`), `3` curated active templates (`sunday-studio`, `tokyo-cyber`, `brutalist-raw`), blog posts (TipTap JSON + sanitized HTML), gallery/video works, brand collaborations, Cloudinary signed uploads, contact inquiries (`submit_bio_inquiry`), `/r/[token]` tracked link clicks, and creator analytics (`get_bio_analytics`).
- **Paid Billing (`salesPaused: true`):** Core tables (`billing_plans`, `subscriptions`, `checkout_sessions`, `payments`, `refund_events`, `provider_events`, `promotions`, `coupon_*`) remain intact and reconciled (`free_default` aligned to `Starter (Biolio Bio Free)` in `INR`), while checkout/upgrade endpoints respect the pilot pause flag cleanly.
- **Instagram Automation (`automationPaused: true`):** All v6 automation tables, webhook queue handlers, and legacy v0 tables are preserved and security-hardened without adding new comment triggers or DM flows.
