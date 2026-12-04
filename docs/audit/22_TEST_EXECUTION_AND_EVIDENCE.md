# 22 — Test Execution & Runtime Verification Evidence (§13, §17)

## 1. Automated Command Baseline (`cli_build_test.txt` & `cli_discovery.txt`)

| Command Run (`C:\Users\vikas\AI-Product-OS\Projects\Biolio\web`) | Exit Code | Observed Output Summary | Scope & Limitations |
| :--- | :---: | :--- | :--- |
| `pnpm lint` (`eslint`) | `0` | Zero warnings/errors | Full TypeScript/ESLint static check. |
| `pnpm typecheck` (`tsc --noEmit`) | `0` | Zero compiler errors | Masked by `as never` / `as any` casts across route handlers (`P2-07`). |
| `pnpm test` (`node --test tests/*.test.mjs`) | `0` | **`53/53` assertions pass** across 6 `.mjs` test files (`creator-auth-flow`, `phase4-production-assurance`, `security-and-matcher`, `site-origin`, `studio-draft`, `v6-audit-verification`) | **Static / unit-only** (file inspection + helper functions); zero browser E2E, zero DB/Auth integration tests (`P2-08`). |
| `pnpm build` (`next build`) | `0` | Built with Next.js `16.4.6` (Turbopack) in `6.4s`; generated static/SSG/dynamic manifest across `92` build units | Build succeeded; ran with local env context (`CI` sets `NEXT_PUBLIC_SITE_URL=https://biolio.site`). |
| `pnpm audit` | **`1`** | **3 advisories:** `1 critical` (`cross-spawn`), `2 moderate` (`minimatch`) in `eslint`/`typescript-eslint` dependency tree | Fails strict `pnpm audit`; CI masks dev issues via `--prod --audit-level high` (`P2-08`). |

---

## 2. Live Runtime Browser & Endpoint Testing (`http://localhost:3100`, `chrome-devtools-mcp`)

Started production bundle via `pnpm start -p 3100` (`✓ Ready in 9.6s`) in isolated context `"biolio-audit"`:

| Route / Endpoint Tested | Viewport / Mode | HTTP Status | Observed Behavior & Console/Network Evidence | Audit Classification |
| :--- | :--- | :---: | :--- | :--- |
| `/` | `1282px` Desktop & `390x844` Mobile | `200` | `0` console errors; `38/38` reqs `200`; `4/4` images loaded; `overflowX: false`; footer `<a href="https://ainjrwbmsndsypbblqqo.supabase.co">` confirmed in live DOM (`P2-01`); `X-Powered-By: Next.js` (`P1-07`). | **Successfully tested** (with `P2-01`, `P1-07`, `P3-02` findings) |
| `/bio`, `/pricing`, `/templates` | `502px` / `390x844` (`/pricing`) | `200` | Zero broken images (`3/3` on `/templates`), `overflowX: false`; console warns unused preloaded CSS on `/bio` & `/pricing` (`P3-03`). | **Successfully tested** |
| `/templates/sunday-studio`, `/tokyo-cyber`, `/brutalist-raw` | `1282px` & `390x844` (`sunday-studio`) / `502px` | `200` | `0` console errors, `0` broken images, `overflowX: false`, preview renders cleanly. | **Successfully tested** |
| `/templates/monograph` | Direct nav | `404` | Server correctly returned HTTP `404` for unmapped template ID. | **Successfully tested** |
| `/faq`, `/contact`, `/privacy`, `/terms`, `/signin`, `/signup`, `/forgot-password` | `502px` / `1282px` | `200` | All render with `overflowX: false`; `/privacy` mentions NFC (`P2-03`); `/signin` & `/signup` miss `<label for>`/`id` (`P3-01`). | **Successfully tested** |
| `/refunds` | Direct nav | `200` | **Failed RSC prefetch (`reqid=83-85`):** background prefetch `/dashboard/billing?_rsc=...` `307` -> `https://localhost:3100/signin` -> **`net::ERR_SSL_PROTOCOL_ERROR`** (`P1-07`). | **Failed** (on background RSC prefetch) |
| `/admin/login` | `502px` / `1282px` | `200` | Renders form; Chrome DevTools flagged **3 unlabeled fields & missing `id`/`name`** (`P3-01`). | **Successfully tested** (a11y issues) |
| `/dashboard`, `/onboarding`, `/admin` (unauthenticated) | Direct nav | `307` -> `200` | Redirected to `/signin?next=%2Fdashboard`, `/signin?next=%2Fonboarding`, and `/admin/login`. | **Partially tested** (unauth guard verified; post-login blocked) |
| **`/nonexistent-biolio-test-404`**, `/vikasgupta28` | Direct nav | **`200` (SOFT 404!)** | **`reqid=45 GET .../nonexistent-biolio-test-404 [200]`!** Streamed Next.js default `404` UI over HTTP `200` response (`P0-06`, `P1-11`). | **Failed (P0-06 Soft-404)** |
| `/robots.txt`, `/sitemap.xml` | `GET` fetch | `200` | Valid disallow/XML rules, but emit **`http://localhost:3000`** (`P2-02`). | **Failed origin check (`P2-02`)** |
| `/api/health`, `/api/ready` | `GET` fetch | `200` | `/api/health` -> `{"status":"ok"}`; `/api/ready` -> `{"status":"ready","latencyMs":2155}`. | **Successfully tested** |
| `/api/admin/users`, `/api/webhooks/instagram`, `/api/account/export` (GET), `/api/webhooks/razorpay` (GET), `/api/media/assets/nonexistent-test` | `GET` probes | `401`, `409`, `405`, `405`, `404` | Exact responses: `ADMIN_UNAUTHENTICATED` (`401`), `FEATURE_PAUSED` (`409`), Method Not Allowed (`405`), Not Found (`404`). | **Successfully tested** (unauth boundaries) |
| Interactive Creator Flows (`/dashboard/*`, onboarding, upload, blog editor, inquiries, export, delete), Interactive Admin Console, Live Public `[handle]` w/ content, Razorpay Flows | All | — | **Not executed live:** **Blocked by authentication / missing service-role & Razorpay env keys / 0 live published bios / read-only non-mutation rule.** | **Blocked** |
