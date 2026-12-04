# 15 — Razorpay, Billing & Subscription Lifecycle Audit (§10)

## 1. Current Operational Mode (`lib/creator-pilot.ts`)
- `CREATOR_PILOT = { automationPaused: true, salesPaused: true }` — intentional free portfolio pilot.
- `POST /api/billing/checkout` returns `409 FEATURE_PAUSED` when `salesPaused = true`. Live Razorpay order creation, payment capture, and refund webhooks were **not triggered** (strict read-only audit + missing Razorpay credentials in `.env.local`).

---

## 2. Payment Model & Security Architecture (Static + SQL Verification)

- **Actual Billing Model:** Fixed prepaid access periods via Razorpay Orders (`monthly` / `annual` checkout sessions + explicit expiration/cancellation `cancel_bio_prepaid_period`), **NOT** auto-charging recurring Razorpay Subscriptions (recurring mandates). Marketing `/pricing` ("Free pilot") avoids misrepresenting auto-renewal, whereas `/refunds` still describes paid `"annual plan or your first monthly subscription"` (`P2-03`).
- **Checkout (`app/api/billing/checkout/route.ts`):** Derives amounts strictly server-side from `billing_plans`; validates `billingInterval` (`monthly`/`annual`); rejects `idempotency-key` collisions; enforces single pending checkout session index (`checkout_sessions_one_pending_per_workspace`); reserves discounted pricing via HMAC-peppered coupon redemption RPC (`reserve_coupon_for_checkout`).
- **Webhook Verification (`app/api/webhooks/razorpay/route.ts:45-100+`):** Fails closed `503 PROVIDER_NOT_READY` if `RAZORPAY_WEBHOOK_SECRET` is empty; bounds raw payload to `1MB`; verifies `X-Razorpay-Signature` via HMAC-SHA256 + `crypto.timingSafeEqual`; persists idempotency ledger in `provider_events`; delegates transactional payment/refund completion to `process_razorpay_payment` / `process_razorpay_refund` and projects entitlements atomically (`project_workspace_entitlements`).

---

## 3. Confirmed Billing & Financial Integrity Defects

| ID | Severity | Finding & Evidence |
| :--- | :--- | :--- |
| **`P0-01`** | Critical | **Admin 100x Fixed-Amount Promotion Corruption (`app/api/admin/promotions/route.ts:32` vs `components/admin/admin-controls.tsx:258,263-264`):** Backend computes `discountInMinorUnits = discountValue * 100` for fixed-amount coupons while UI simultaneously displays `<option value="fixed_amount">Fixed Minor ($)</option>` and label `Discount (₹)` (or `"paise"`). Entering minor units (`paise`) as labeled causes a 100x over-discount; UI also conflates `$` USD vs `₹` INR despite live `billing_plans` using `INR`. |
| **`P0-03`** | Critical | **Duplicate Free Plans, IG Entitlement Leak on Free Fallback & Overloaded Coupon RPC (`021_v6_billing_lifecycle.sql:44-45,89-93`, `billing_plans` live DB):** Live `billing_plans` has BOTH `free` (legacy snake_case entitlements `bio_max_links`) and `free_default` (dot-notation `bio.max_links` + `ig.monthly_action_quota: 100`). Furthermore, `project_workspace_entitlements` (`021:44-45,89-93`) initializes `v_ig_state := 'starter'` on free fallback, conflicting with `029`/`032` (`ig_state = 'locked'`). Live DB also exposes two overloaded `reserve_coupon_for_checkout` signatures (`steps/4530`, `4534`), risking ambiguity. |
| **`P1-02`** | High | **Admin Refund Button Permanently Disabled (`app/admin/billing/page.tsx:14`):** `<AdminBillingDashboard canRefund={false} ... />` hardcodes `false`, preventing authorized `billing.refund` admins from initiating Razorpay refunds via UI. |
| **`P0-02`** | Critical | **Missing Razorpay Secrets (`cli_discovery.txt:7183-7185`, missing in `.env.local`):** `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, and `RAZORPAY_WEBHOOK_SECRET` are placeholder/absent; `.env.local` has no Razorpay config. |
| **`P2-06`** | Medium | **Creator Cancellations Pollute `admin_audit_logs` & Queued Subscriptions (`021:54-61,272-276,623-634`):** `cancel_bio_prepaid_period` records creator subscription opt-outs into `admin_audit_logs`; backend queues upcoming subscriptions while UI surfaces only 1 active projection (`LIMIT 1`). |
