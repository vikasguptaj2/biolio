# 15 — Billing, Coupons & Workspace Entitlements (`S16`, Task 07)

In the active Biolio Bio launch pilot, Razorpay purchases and Instagram Auto DM are paused (`CREATOR_PILOT.salesPaused = true`, `CREATOR_PILOT.automationPaused = true` in `lib/creator-pilot.ts`; `pausedFeature` returns HTTP `409 FEATURE_PAUSED`), while PostgreSQL plan schemas, entitlement projection, coupon caps, and reconciliation jobs are hardened so background jobs or catalog rows cannot accidentally unlock Automation.

---

## 1. Plan Normalization, Pilot Lock & Runtime Matrix (`P0-03`, `S16`, Task 07)

- **Resolved Dual Free Plan Ambiguity (`20261203153000` & `20261204180000`):**
  - Retired legacy `free` row by setting `is_active_for_sale = false` without breaking existing FK references.
  - Aligned canonical `free_default` row to `name = 'Starter (Biolio Bio Free)'` and `currency = 'INR'`.
  - Marked `instagram_automation` and `bundle` `billing_plans` rows `is_active_for_sale = false` during pilot pause while retaining all catalog & payment ledger rows.
- **Database + Application Pilot Automation Lock (`20261204150000` & `20261204180000`):**
  - `20261204150000` hardens `public.workspace_entitlements` column defaults (`ig_state = 'locked'`, `automation_monthly_action_quota = 0`).
  - `20261204180000` adds `feature.instagram_automation_enabled` (`false` in `feature_flags`), updates `project_workspace_entitlements(uuid)` to clamp `ig_state = 'locked'`, `ig_tier = 'free'`, `automation_max_active_rules = 0`, `automation_monthly_action_quota = 0`, `automation_public_replies_enabled = false`, and `automation_attribution_enabled = false` even if historical `instagram_automation` or `bundle` subscriptions exist, updates `expire_due_bio_subscriptions()` to expire overdue subscriptions across all modules and re-project safely, and drops unrevoked legacy `008` helper `public.apply_workspace_plan_entitlements(uuid,text,text,text)`.
  - `lib/server/entitlements/guard.ts` (`requireEntitlement`) also checks `CREATOR_PILOT.automationPaused` alongside `evaluated.isAutomationProductLocked`, while allowing `module: "none"` for account export/deletion routes.
- **Commercial Free Limits vs Active Pilot Capacity (Explicit Reconciliation):**
  - **`public.billing_plans` (`free_default`) & `public.workspace_entitlements`:** Store the commercial Starter baseline limits (`bio.max_links = 5`, `bio.max_gallery_items = 6`, `bio.max_blog_posts = 1`, `ig.max_active_rules = 0`, `ig.monthly_action_quota = 0`) so billing projections and historical records remain authoritative once paid plans open.
  - **Active Pilot Studio Override (`031_bio_snapshot_publication.sql` + `lib/entitlements.ts`):** `031` dropped row-level `trg_enforce_bio_*_quota` triggers in favor of whole-collection pilot capacity (`100` links, `200` gallery items, `100` collabs, `100` blog posts in `save_bio_studio`), matching `evaluateWorkspaceEntitlements()` (`activePlanId: "creator_pilot"`, `bioMaxLinks: null`, `bioMaxGalleryItems: null`, `bioMaxBlogPosts: null`, `canUseBlogPublishing: true`, `isAutomationProductLocked: true`, `igState: "locked"`, `automationMonthlyActionQuota: 0`).
- **Workspace Resolution & Legal Copy:**
  - `requireWorkspaceAccess` fetches active memberships with `.limit(2)` (`409 WORKSPACE_AMBIGUOUS`) rather than throwing unhandled `maybeSingle()` errors.
  - Public `/terms` (`app/terms/page.tsx`) and `/refunds` (`app/refunds/page.tsx`) align with fixed-period prepaid terms and the free Biolio Bio pilot.

---

## 2. Coupon Cap & Refund Security Fixes (`P0-01`, `P1-02`)

1. **INR Fixed-Amount Overflow Prevention (`P0-01`):**
   - PostgreSQL stores minor monetary amounts as `integer` (`int4` max `2,147,483,647` paise).
   - `app/api/admin/promotions/route.ts` caps `fixed_amount` at `20_000_000` INR (`discountValue * 100 <= 2,000,000,000` paise), matching `max="20000000"` and UI label `Fixed Amount (₹ INR)` in `components/admin/admin-controls.tsx`.
2. **Legacy Ambiguous RPC Overload Removal (`S16`):**
   - `20261203153000` dropped duplicate 10-arg `(text, ..., integer)` overload of `reserve_coupon_for_checkout` (retaining typed `billing_interval`), plus legacy 5-arg `process_razorpay_payment` and 3-arg `process_razorpay_refund` overloads.
3. **Refund Initiation UI (`P1-02`) & Error Hygiene:**
   - `app/admin/billing/page.tsx` passes `canRefund={actor.permissions.includes("billing.refund")}` to `<AdminBillingDashboard />`, backed by `admin_reserve_refund` and Razorpay webhook confirmation (`process_razorpay_payment` also enforces `v_plan.module = 'bio'`).
   - Admin billing and promotion routes map PostgreSQL errors through `adminRpcErrorResponse` (`lib/server/admin/http.ts`) without exposing raw SQL error text.

---

## 3. Typed API, Covering FK Indexes & Reconciliation Schedule

- **No `as never` / `createClient as any`:** Typed clients enforced across `/api/billing/{checkout,coupon-preview,status,cancel,invoices}/route.ts`, `/api/webhooks/razorpay/route.ts`, `/api/admin/{billing,promotions}/route.ts`, and `/api/jobs/reconcile/route.ts`.
- **Reconciliation Cron (`vercel.json`):** `/api/jobs/reconcile` runs `*/15 * * * *` to run `expire_due_bio_subscriptions()` and reconcile stale pending checkouts, expired coupon reservations, and Razorpay provider events.
- **Covering FK Indexes (`20261203153000` + `20261204150000`):** Covers `subscriptions(plan_id, plan_version)`, `payments(subscription_id)`, `refund_events(workspace_id, initiated_by)`, `provider_events(workspace_id)`, `checkout_sessions(user_id, coupon_redemption_id)`, `promotions(created_by)`, `coupon_code_batches(promotion_id, created_by, last_exported_by)`, `coupon_codes(batch_id, assigned_workspace_id)`, and `coupon_redemptions(coupon_code_id, promotion_id, subscription_id, plan_id/plan_version, redeemed_by_user_id)`.
