# 15 — Billing, Coupons & Workspace Entitlements (`S16`)

In the active Biolio Bio launch pilot, Razorpay purchases are paused (`CREATOR_PILOT.salesPaused = true` in `lib/creator-pilot.ts`), while the underlying PostgreSQL catalog, entitlement projector, coupon checks, and cron reconciliation are hardened for safe unpause.

---

## 1. Plan Normalization & Entitlement Projection Fix (`P0-03`)

- **Resolved Dual Free Plan Ambiguity (`20261203153000`):**
  - Retired legacy `free` row by setting `is_active_for_sale = false` without breaking existing FK rows.
  - Aligned canonical `free_default` row to `name = 'Starter (Biolio Bio Free)'` and `currency = 'INR'`.
- **Fixed `project_workspace_entitlements(uuid)` (`P0-03`):**
  - Remotely, both live workspaces (`vikasgupta`, `vikasgupta28`) previously projected `ig_state = 'starter'` because fallback defaulted Instagram automation to `'starter'` and JSON key extraction missed snake_case vs dot-notation variants.
  - Updated `project_workspace_entitlements` so Instagram defaults to `v_ig_state := 'locked'` unless an active/trialing automation or bundle subscription applies, reads both dotted and underscore JSON keys safely, and re-projects all existing workspaces in the migration.

---

## 2. Coupon Cap & Refund Security Fixes (`P0-01`, `P1-02`)

1. **INR Fixed-Amount Overflow Prevention (`P0-01`):**
   - PostgreSQL stores minor monetary amounts as `integer` (`int4` max `2,147,483,647` paise). Previously, unvalidated fixed rupee discounts could exceed `int4` when multiplied by `100`.
   - `app/api/admin/promotions/route.ts` now caps `fixed_amount` at `20_000_000` INR (`20_000_000 * 100 = 2,000,000,000` paise), matching `max="20000000"` and label `Fixed Amount (₹ INR)` in `components/admin/admin-controls.tsx`.
2. **Legacy Ambiguous RPC Overload Removal (`S16`):**
   - Dropped duplicate 10-arg `(text, ..., integer)` overload of `reserve_coupon_for_checkout` (retaining typed `billing_interval`), plus legacy 5-arg `process_razorpay_payment` and 3-arg `process_razorpay_refund` overloads.
3. **Refund Initiation UI (`P1-02`):**
   - Updated `app/admin/billing/page.tsx` to pass `canRefund={actor.permissions.includes("billing.refund")}` into `<AdminBillingDashboard />`, backed by atomic idempotent `admin_reserve_refund` and Razorpay webhook confirmation.

---

## 3. Typed API & Reconciliation Schedule

- Removed `as never` / `as any` casts in `/api/billing/{checkout,coupon-preview,status,cancel,invoices}/route.ts`, `/api/webhooks/razorpay/route.ts`, `/api/admin/{billing,promotions}/route.ts`, and `/api/jobs/reconcile/route.ts`.
- Verified `/api/jobs/reconcile` runs on `*/15 * * * *` in `vercel.json` to reconcile pending checkouts, expired reservations, and Razorpay provider events.
