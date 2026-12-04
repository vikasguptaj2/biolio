# 20 — Dependency, Tooling & Code Quality Audit (§17)

## 1. Tooling, Config & Dependency Security (`web/package.json`, `cli_discovery.txt`)

- **Framework Baseline:** Next.js `16.4.6` (`react@19.3.0`, `react-dom@19.3.0`), TypeScript `5.9.3`, ESLint `9.39.5` (`eslint-config-next@16.4.6`), Tailwind `4.3.3` (`@tailwindcss/turbopack@4.3.3`), `pnpm@12.16.1`. All Tiptap packages aligned on `2.27.3` (`33` total root packages).
- **Static Checks Executed Safely (Read-Only):**
  - `pnpm lint` -> **`exit=0`** (clean).
  - `pnpm typecheck` -> **`exit=0`** (`tsc --noEmit` clean).
  - `pnpm test` -> **`exit=0`** (`53/53` assertions pass in `tests/*.test.mjs`).
  - `pnpm build` -> **`exit=0`** (Next `16.4.6` Turbopack clean build; `92` routes compiled in `6.4s`).
  - **`pnpm audit` (`P2-08`) -> `exit=1` (3 Advisories Found in devDependency ESLint tree):**
    - `1 critical`: `cross-spawn` `>=7.0.0 <7.1.0` (`GHSA-ghv9-86vm-4v8m`, Windows batch command injection) via `eslint` / `eslint-config-next` (`27` paths). *(Note CI runs `pnpm audit --prod --audit-level high`, masking dev advisories locally).*
    - `2 moderate`: `minimatch` (`GHSA-g3hv-75wg-m249`, `GHSA-c859-jr93-m5j4`) via `typescript-eslint`.

---

## 2. Code Quality, Type Safety & Maintainability Findings

| ID | Severity | Category | Observed Evidence |
| :--- | :--- | :--- | :--- |
| **`P2-07`** | Medium | **`as never` / `as any` Type Escapes & Dual `database.types.ts`** | Both `src/types/database.types.ts` and `types/database.types.ts` exist locally (`tsconfig.json` vs outdated Supabase types). Consequently, `lib/admin-auth.ts`, `lib/server/bio/studio.ts`, `app/api/billing/checkout/route.ts`, `app/api/webhooks/razorpay/route.ts`, `app/api/account/export/route.ts`, `app/api/account/delete/route.ts`, and `app/api/jobs/drain/route.ts` bypass Supabase typing via repeated `as never` / `// eslint-disable-next-line @typescript-eslint/no-explicit-any` wrappers — **which directly hid compile-time errors like querying non-existent `workspace_subscriptions` (`P0-05`) and invalid `private_integrations.instagram_credentials` syntax (`P0-05`)!** |
| **`P2-07`** | Medium | **Duplicated Request-Body Readers & Oversized Modules** | Custom manual `request.body?.getReader()` byte-bounding loops are copy-pasted in `app/api/billing/checkout/route.ts:49-76`, `app/api/webhooks/razorpay/route.ts:25-43`, and `app/api/admin/auth/route.ts:38-59` despite shared `lib/server/http/bounded-body.ts` existing. Several core files exceed 350–480 lines (`lib/admin-auth.ts` 449, `studio.ts` 432, `portfolio-site.tsx` 444, `admin-controls.tsx` 488). |
| **`P2-08`** | Medium | **Static-Only Test Suite (`tests/*.test.mjs`)** | All `53` tests in `tests/*.test.mjs` inspect files via `fs.readFileSync` + regex/string assertions (plus unit helpers like `matcher` and `site-origin`). Zero Playwright/browser/database/auth runtime integration tests execute in CI; furthermore `v6-audit-verification.test.mjs` asserts stale historical expectations (`"17 templates"`, `P1-05`). |
| **`P2-09`** | Medium | **Redundant Code Repositories & Dead Routes** | Workspace contains parallel stale directories `Projects/Biolio/02-New-Implementation/` (own `.git`) and `Projects/Biolio/web-next-security-20261118/` (`codex/next-security-20261118`), plus deprecated stubs `/api/admin/ops` (`410`) and `/dashboard/automation` (redirect). |
