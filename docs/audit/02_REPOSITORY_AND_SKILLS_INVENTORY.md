# 02 — Repository, Environment & Agent Skills Inventory

## 1. Repository & Git Baseline (`cli_discovery.txt` & `cli_build_test.txt`)

- **OS / Shell:** Windows (`node v24.19.0`, `pnpm 12.16.1`)
- **Primary Workspace Path:** `C:\Users\vikas\AI-Product-OS\Projects\Biolio\web`
- **Root Directory (`C:\Users\vikas\AI-Product-OS`) Branch:** Workspace root is not a git repo; instead independent nested git repos exist under `Projects\Biolio\`:
  1. `Projects\Biolio\web\.git` — branch **`main`**, commit **`7fcecbc77c20c3bb768d9b4d1be7559c8650ff2a`** (clean working tree at baseline). Canonical active application.
  2. `Projects\Biolio\web-next-security-20261118\.git` — branch **`codex/next-security-20261118`**, commit **`7fb6a3273f59e4071210d493902a7338f9e77b58`** (clean working tree). Archived prior snapshot (`P2-09`).
  3. `Projects\Biolio\02-New-Implementation\.git` — unmodified `create-next-app` starter (`src/app/page.tsx`) (`P2-09`).
- **Additional Workspace Artifacts (`Projects\Biolio\`):**
  - `00-Product-Documentation\biolio-unified-enterprise-platform.html` (historical HTML product doc).
  - `web\supabase\.temp\cli-latest` (local CLI temp artifact).
  - `web\docs\` (11 existing markdown docs + `operations/phase4-production-assurance.md`).

---

## 2. Application Stack & Dependency Versions (`web/package.json` & `pnpm list --depth=0`)

| Package / Runtime | Declared Range | Resolved Installed Version | Purpose |
| :--- | :--- | :--- | :--- |
| `next` | `16.4.6` | `16.4.6` | App Router framework + Turbopack |
| `react` / `react-dom` | `19.3.0` | `19.3.0` | UI runtime |
| `@supabase/supabase-js` | `^2.49.1` | `2.118.0` | Supabase Postgres / Auth / RPC client |
| `@supabase/ssr` | `^0.5.2` | `0.5.2` | SSR cookie session helper |
| `@tiptap/*` (15 packages) | `^2.11.5` | `2.27.3` | Rich-text blog editor & HTML serializer |
| `lucide-react` | `^1.16.0` | `1.66.0` | Icon library |
| `clsx` / `tailwind-merge` | `^2.1.1` / `^3.0.2` | `2.1.1` / `3.7.0` | Class composition utilities |
| `server-only` | `^0.0.1` | `0.0.1` | Compile-time server boundary enforcement |
| `typescript` / `tailwindcss` / `eslint` | `^5` / `^4` / `^9` | `5.9.3` / `4.3.3` / `9.39.5` | Dev toolchain (`@tailwindcss/turbopack@4.3.3`, `eslint-config-next@16.4.6`) |

*Playwright Status:* Not declared in `web/package.json` (`pnpm exec playwright` fails); global `playwright-cli` exists at `C:\nvm4w\nodejs\playwright-cli.ps1`.

---

## 3. Repository Asset Count Summary (`web/`)

- **App Pages (`page.tsx`):** 42 routes (11 marketing/legal, 5 auth/reset, 1 onboarding, 9 creator dashboard, 13 admin console, 3 public creator routes `/[handle]`, `/[handle]/blog/[slug]`, `/[handle]/work/[id]`).
- **Layouts:** 3 (`app/layout.tsx`, `app/dashboard/layout.tsx`, `app/admin/layout.tsx`).
- **API Route Handlers (`app/api/**/route.ts`):** 41 files.
- **Metadata & Non-API Handlers:** 6 (`robots.ts`, `sitemap.ts`, `r/[token]/route.ts`, `auth/callback/route.ts`, `auth/continue/route.ts`, `auth/signout/route.ts`).
- **Tests:** 6 Node `--test` `.mjs` suites (`tests/*.test.mjs`) + 2 SQL test files (`supabase/tests/*.sql`).
- **Local Migrations:** 39 `.sql` files in `supabase/migrations/`.

---

## 4. Mandatory Skills & Connected Tools Utilization Report (§3)

Inspected environment paths via `cli_discovery.txt` (`150-300+`):
- `C:\Users\vikas\AI-Product-OS\.agents` — present (`teamwork/` historical workflow artifacts, not Biolio-specific skills).
- `Projects\Biolio\.agents`, `\.agent`, `\.claude`, `\.cursor`, and `web\.agents`, `\.agent`, `\.claude`, `\.cursor` — all verified `MISSING`.
- Global skill stores discovered: `C:\Users\vikas\.agents\skills\`, `C:\Users\vikas\.gemini\config\skills\`, and `C:\Users\vikas\.gemini\antigravity\builtin\skills\`.

### Skills & MCP Tools Inventory

| Skill / Tool | Location | Purpose | Audit Areas Covered | Status & Limitations |
| :--- | :--- | :--- | :--- | :--- |
| **`browser-testing-with-devtools`** (Skill) | `C:\Users\vikas\.gemini\config\skills\browser-testing-with-devtools\SKILL.md` | Real-browser DOM, console, network, header & responsive audit | §7.1, §7.2, §12, §13, §15, §16 | **Successfully Used.** Drove live `http://localhost:3100` checks via `chrome-devtools-mcp`. |
| **`playwright-cli`** (Skill) | `C:\Users\vikas\.gemini\config\skills\playwright-cli\SKILL.md` | CLI Playwright browser automation reference | §13 | **Read & Evaluated (Deferred).** Interactive authenticated / write-dependent browser flows stayed blocked by audit read-only rules & `.env.local` auth/DB setup; live runtime coverage completed cleanly via `chrome-devtools-mcp`. |
| **`chrome-devtools-mcp`** (MCP Server) | System MCP | Live Chromium inspection | Public pages, redirects, HTTP headers, console, network, `390x844` mobile & `1280x800` desktop | **Successfully Used.** Verified live soft-404 on `/nonexistent-biolio-test-404`, RSC prefetch `ERR_SSL_PROTOCOL_ERROR`, `x-powered-by`, `supabase.co` footer leak, form accessibility issues. |
| **`supabase_mcp`** (MCP Server) | System MCP | Read-only SQL & metadata inspection | §8, §10, §11, §16, §19 | **Successfully Used.** Audited project `ainjrwbmsndsypbblqqo` (62 tables, 1 view, 32 remote migrations, Edge Function `creator-api`, security/performance/health advisors, exact row counts). |
| **`supabase`** (Secondary MCP) | System MCP | Secondary Supabase server | §8 | **Failed (`Unauthorized`).** Missing MCP access token; superseded completely by `supabase_mcp`. |
| Additional Discovered Local Skills (`supabase`, `supabase-postgres-best-practices`, `vercel-react-best-practices`, `security-and-hardening`, `ui-ux-pro-max`, `web-design-guidelines`, etc.) | `C:\Users\vikas\.gemini\config\skills\` | Domain reference guidelines | Reference discovery only | **Discovered Only (Not Loaded Directly).** Direct primary source code, live Postgres `ainjrwbmsndsypbblqqo` queries, Next.js `16.4.6` behavior, and live Chrome DevTools outputs provided direct factual evidence. |
