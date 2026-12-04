# 15 — Billing, Coupons & Workspace Entitlements (`S16`)

In the active Biolio Bio launch pilot, Razorpay purchases and Instagram Auto DM are paused (`CREATOR_PILOT.salesPaused = true`, `CREATOR_PILOT.automationPaused = true` in `lib/creator-pilot.ts`; `pausedFeature` returns HTTP `409 FEATURE_PAUSED`), while PostgreSQL plan schemas, entitlement projection, coupon caps, and reconciliation jobs are hardened for safe future unpause.

---

## 1. Plan Normalization, Entitlement Defaults & Runtime Guards (`P0-03`, `S16`)

- **Resolved Dual Free Plan Ambiguity (`20261203153000`):**
  - Retired legacy `free` row by setting `is_active_for_sale = false` without breaking existing FK references.
  - Aligned canonical `free_default` row to `name = 'Starter (Biolio Bio Free)'` and `currency = 'INR'`.
- **Fixed `project_workspace_entitlements(uuid)` & Column Defaults:**
  - Remotely, live starter workspaces previously projected `ig_state = 'starter'` because fallback defaulted Instagram automation to `'starter'` and JSON key extraction skipped dotted/underscore variants.
  - `20261203153000` updated `project_workspace_entitlements` so `v_ig_state := 'locked'` unless an active/trialing automation or bundle subscription applies, and re-projected existing workspaces.
  - `20261204150000` additionally hardens `public.workspace_entitlements` column defaults (`ALTER COLUMN ig_state SET DEFAULT 'locked'`, `ALTER COLUMN automation_monthly_action_quota SET DEFAULT 0`) so newly inserted rows cannot briefly inherit `'starter'` before projection runs.
- **Typed Service & HTTP Guards (`lib/server/entitlements/guard.ts`, `lib/server/http/guard.ts`):**
  - `requireEntitlement(workspaceId, module)` accepts `"bio" | "instagram_automation" | "none"` (so account-level privacy routes `/api/account/export` and `/api/account/delete` work reliably even when modules are locked).
  - `requireWorkspaceAccess` fetches active memberships with `.limit(2)` and fails closed (`409 WORKSPACE_AMBIGUOUS`) rather than throwing unhandled `maybeSingle()` errors if duplicate active memberships exist.
  - Public `/terms` (`app/terms/page.tsx`) and `/refunds` (`app/refunds/page.tsx`) legal copy are aligned with fixed-period prepaid terms and the free Biolio Bio pilot (no misleading auto-renewal claims).

---

## 2. Coupon Cap & Refund Security Fixes (`P0-01`, `P1-02`)

1. **INR Fixed-Amount Overflow Prevention (`P0-01`):**
   - PostgreSQL stores minor monetary amounts as `integer` (`int4` max `2,147,483,647` paise).
   - `app/api/admin/promotions/route.ts` caps `fixed_amount` at `20_000_000` INR (`discountValue * 100 <= 2,000,000,000` paise), matching `max="20000000"` and UI label `Fixed Amount (₹ INR)` in `components/admin/admin-controls.tsx`.
2. **Legacy Ambiguous RPC Overload Removal (`S16`):**
   - `20261203153000` dropped duplicate 10-arg `(text, ..., integer)` overload of `reserve_coupon_for_checkout` (retaining typed `billing_interval`), plus legacy 5-arg `process_razorpay_payment` and 3-arg `process_razorpay_refund` overloads.
3. **Refund Initiation UI (`P1-02`) & Error Hygiene:**
   - `app/admin/billing/page.tsx` passes `canRefund={actor.permissions.includes("billing.refund")}` to `<AdminBillingDashboard />`, backed by `admin_reserve_refund` and Razorpay webhook confirmation.
   - Admin billing and promotion routes map PostgreSQL errors through `adminRpcErrorResponse` (`lib/server/admin/http.ts`) without exposing raw SQL error text.

---

## 3. Typed API, Covering FK Indexes & Reconciliation Schedule

- **No `as never` / `createClient as any`:** Typed clients enforced across `/api/billing/{checkout,coupon-preview,status,cancel,invoices}/route.ts`, `/api/webhooks/razorpay/route.ts`, `/api/admin/{billing,promotions}/route.ts`, and `/api/jobs/reconcile/route.ts`.
- **Reconciliation Cron (`vercel.json`):** `/api/jobs/reconcile` runs `*/15 * * * *` to reconcile stale pending checkouts, expired coupon reservations, and Razorpay provider events.
- **Covering FK Indexes (`20261203153000` + `20261204150000`):** Covers `subscriptions(plan_id, plan_version)`, `payments(subscription_id)`, `refund_events(workspace_id, initiated_by)`, `provider_events(workspace_id)`, `checkout_sessions(user_id, coupon_redemption_id)`, `promotions(created_by)`, `coupon_code_batches(promotion_id, created_by, last_exported_by)`, `coupon_codes(batch_id, assigned_workspace_id)`, and `coupon_redemptions(coupon_code_id, promotion_id, subscription_id, plan_id/plan_version, redeemed_by_user_id)`.
