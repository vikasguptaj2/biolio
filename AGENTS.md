<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->


## Biolio Repository Rules

- **Single Source of Truth:** Only modify application code and docs inside this `web/` directory. Do not recreate sibling backup folders or duplicate doc trees.
- **Canonical Docs:** Keep documentation consolidated across [README.md](README.md), [docs/PRODUCT.md](docs/PRODUCT.md), [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), [docs/OPERATIONS.md](docs/OPERATIONS.md), and [docs/STATUS.md](docs/STATUS.md). Use relative links rather than machine-specific file paths.
- **Database & Hosting Guardrails:**
  - Authorized hosted Supabase project is strictly `ainjrwbmsndsypbblqqo` (`linksy`, org `tsvieefitcgnhwistbmq`). Never target unrelated projects.
  - Never run `supabase db reset`, unapproved DDL, migration repairs, or destructive tests against the hosted database. Keep all `db reset` and synthetic E2E fixtures strictly inside local Supabase (`127.0.0.1:54322`) and `biolio-e2e-test/workspaces` Cloudinary namespaces.
  - Forward-only migrations live in `supabase/migrations/`.
  - Canonical generated database types live in [src/types/database.types.ts](src/types/database.types.ts) with the required compatibility re-export shim in [types/database.types.ts](types/database.types.ts).
- **Release Scope Discipline:** Biolio Bio V1.0 is active under the free portfolio pilot (`evaluateWorkspaceEntitlements` in [lib/entitlements.ts](lib/entitlements.ts)). Keep Instagram automation and Razorpay checkout paused until explicitly approved for launch.
- **Verification Entry Points:** Use [scripts/verify-release.ps1](scripts/verify-release.ps1) (`-Mode focused`, `-StaticOnly`, `-Mode browser`, or `-Mode full`) and [scripts/supabase-remote.ps1](scripts/supabase-remote.ps1) (`pnpm supabase:inspect`). Never fake pass results or store test credentials in tracked files.
