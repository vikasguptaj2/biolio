# Biolio Web Application

Biolio is a creator digital identity and portfolio platform. This directory (`Projects/Biolio/web`) is the single authoritative application repository and local development workspace.

- **Production Domain:** `https://www.biolio.site` (`biolio.site`)
- **Hosted Supabase Project:** `ainjrwbmsndsypbblqqo` (`linksy`, organization `tsvieefitcgnhwistbmq`)
- **Stack:** Next.js App Router (16.4.6), React, TypeScript, Tailwind CSS v4, pnpm, Supabase Auth & PostgreSQL 17, Cloudinary, Tiptap, Vercel

## Quick Start

1. Configure `.env.local` from [`.env.example`](.env.example) without committing credentials.
2. Install dependencies:
   ```powershell
   pnpm install
   ```
3. Start the isolated local Supabase stack (PostgreSQL 17 + Auth + Mailpit), verify local-only targeting (`127.0.0.1` / `localhost` endpoints with zero remote `SUPABASE_DB_URL` or `SUPABASE_PROJECT_REF` overrides), and reset local migrations (in Supabase CLI 3.6.0 `db reset` targets local by default—never pass `--remote`):
   ```powershell
   npx --yes supabase start
   npx --yes supabase status -o env
   npx --yes supabase db reset --workdir .
   ```
4. Run the development server:
   ```powershell
   pnpm dev
   ```

## Verification Commands

- **Static checks (no Docker required):** `powershell -NoProfile -ExecutionPolicy Bypass -File scripts/verify-release.ps1 -Mode focused -StaticOnly`
- **Focused checks:** `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build`
- **Full local release gate (Docker + local Supabase + SQL suites + E2E):** `pnpm verify:full`
- **Hosted Supabase inspection (read-only, fail-closed):** `pnpm supabase:inspect`

## Canonical Documentation

- [AGENTS.md](AGENTS.md) — Agent working rules, safety guardrails, and verification entry points
- [docs/PRODUCT.md](docs/PRODUCT.md) — Biolio Bio V1.0 active product scope, templates, and deferred modules
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — Application architecture, auth, tenancy, media, and analytics design
- [docs/OPERATIONS.md](docs/OPERATIONS.md) — Environment configuration, Supabase migration ledger safety, backups, cron jobs, and deployment
- [docs/STATUS.md](docs/STATUS.md) — Current implementation status, verification baseline, and remaining release blockers
