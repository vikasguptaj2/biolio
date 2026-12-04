# 05 — Creator Experience & Workspace Audit (§7.3, §7.4, §7.5, §7.7, §7.8, §7.11, §7.15)

## 1. Access & Boundary Isolation (§6.B)
- **Strict Separation Verified:** `app/dashboard/layout.tsx` authenticates via Supabase Auth (`getSessionContext()`), checks `isSuspended` (`lines 72-90`) cleanly showing an account suspension card with sign-out form, and never exposes Admin Console navigation, feature flags, or platform internal tables.
- **Role Scoping:** `requireWorkspaceAccess({ minRole, module })` derives `workspaceId` exclusively from verified membership in `workspace_members`, never trusting client-supplied `workspaceId`.

---

## 2. Creator Onboarding Workflow (§7.3)
- **Entry (`app/onboarding/page.tsx`):** Checks `ctx.user`, `ctx.user.email_confirmed_at`, `ctx.isSuspended`, and existing `ctx.workspace`. Pre-populates `preferred_handle` from signup user metadata.
- **Provisioning RPCs (`029_v6_workspace_signup_policy.sql`, `032_creator_onboarding.sql`):** Atomically creates `workspaces`, `workspace_members (role='owner')`, `workspace_entitlements`, `bio_profiles`, and claims unique handle while checking `reserved_handles` (`49` reserved routes live).
- **Defects Identified:**
  - **`P2-05` Handle Pattern Divergence:** Landing form (`/`) & `lib/server/bio/public.ts:8` validate 2–30 chars (`/^[a-z0-9][a-z0-9_-]{1,29}$/`), whereas `app/api/bio/handle/check/route.ts:11` requires 3–30 chars (`{2,29}`), and legacy `creator-api` requires 3–24 chars. A creator typing a 2-character handle on `/` is sent to `/signup`, only to have availability check reject it as `"invalid"`.
  - **`P0-03` Onboarding vs Fallback Entitlement Drift:** While `032` locks IG automation (`ig_state = 'locked'`), live `project_workspace_entitlements` (`021:44-45,89-93`) defaults `free_default` to `v_ig_state := 'starter'`.

---

## 3. Website Studio & Atomic Persistence (§7.5)
- **Draft & Publish Architecture (`lib/server/bio/studio.ts`, `app/api/bio/studio/publication/route.ts`, `020`, `031`):**
  - `save_bio_studio` RPC takes `p_expected_draft_version` and rejects concurrent stale tabs with `409 SAVE_CONFLICT` (`studio.ts:406-421`).
  - `publication/route.ts` uses an idempotent UUIDv4 `requestId`, calls `change_bio_publication`, and **post-verifies** live visibility using cookie-free `getPublishedBio(result.handle)` before confirming `publicUrl` (`lines 34-42`).
  - **Template Switching Preservation:** `BIO_TEMPLATES` (`sunday-studio`, `tokyo-cyber`, `brutalist-raw`) render identically structured `SnapshotBioPayload` (`profile`, `links`, `gallery`, `collaborations`, `blog_posts`), preserving content across switches.
- **Gaps:**
  - `app/dashboard/{error,loading}.tsx` missing (`P1-11`).
  - `lib/server/bio/studio.ts:48-52` defaults missing `sections_visibility` booleans to `true` and reconstructs full 7-section ordering defensively, which is good, though multi-tab unsaved local edits rely on client draft hook (`use-studio-draft.ts`) + reload on `409`.
  - No UI rollback UI to revert directly to an older `bio_published_versions` row (`031` stores historical snapshots on publish, without self-serve version restore button).

---

## 4. Profile, Social Links, Portfolio, Video URLs & Collaborations (§7.7, §7.8, §7.11)
- **Tracked Links (`/r/[token]/route.ts`, `studio.ts:54-60`):**
  - Links use UUID identity preservation (`savedIds`) and stable `opaque_token` redirects.
  - Only `published` profiles with active/visible links resolve in `public_bio_link` RPC.
  - **`P2-05` Protocol Conflict:** `studio.ts:59` -> `normalizePublicHttpsUrl` upgrades `http:` to `https:`, while `/r/[token]/route.ts:15` rejects raw `http:` links (`["https:", "mailto:", "tel:"]`). Any legacy/manual `http:` link fails with `404` on `/r/[token]`.
- **Portfolio & Video Policy Enforcement (`lib/video-links.ts`, `components/bio/public-video.tsx`):**
  - Video file uploads are explicitly blocked at both upload signer (`cloudinary/sign/route.ts:36-37`, returning `422 VIDEO_LINK_REQUIRED`) and finalize (`cloudinary/finalize/route.ts:56-58`).
  - External videos pass `parsePublicVideoLink`: embeds only **YouTube** (`youtube-nocookie.com/embed/...`), **Vimeo** (`player.vimeo.com/video/...`), and **Google Drive** (`drive.google.com/file/d/.../preview`), matching CSP `frame-src`. All other valid URLs (e.g., X/Twitter or custom reels) safely render an outbound external card (`target="_blank" rel="noopener noreferrer"`, `public-video.tsx:38-58`) — **zero unrestricted iframes**.
- **Brand Collaborations (`components/bio/portfolio-site.tsx`):**
  - Renders `brand_name`, `role_title`/`campaign_title`, `summary`, `category`, `collab_year`, optional `case_study_url`, and verified `logo_media_id` without fabricated "Verified Partner" claims.

---

## 5. Account Lifecycle, DPDP Data Export & Erasure (§7.15)
- **Settings (`app/dashboard/settings/`):** Handles profile updates, workspace handle rename (`handle_history` alias redirects), password/session preferences, DPDP export, and permanent deletion confirmation (`confirmSlug === ctx.workspaceSlug`).
- **`P0-05` CRITICAL DEFECTS IN DPDP EXPORT & DELETION:**
  1. `app/api/account/export/route.ts:41` queries `db.from("workspace_subscriptions").select("*").eq("workspace_id", ctx.workspaceId)` — **`workspace_subscriptions` does not exist** (canonical table is `public.subscriptions`), returning `null`/`[]` instead of creator billing/subscription history on GDPR/DPDP Subject Access Exports.
  2. `app/api/account/delete/route.ts:64-67` calls `db.from("private_integrations.instagram_credentials" as never).delete()` — **invalid PostgREST schema syntax** (`supabase-js` treats dots inside `.from()` as table names in `public`, requiring `.schema("private_integrations").from("instagram_credentials")`), silently failing encrypted credential deletion during permanent account closure.
  3. Notice also `account/delete/route.ts:43-51` writes creator account closure into `admin_audit_logs` alongside real admin events (`P2-06`).
- **Testing Status:** All `/dashboard/*` interactive UI & API mutation tests are **Blocked by authentication / missing configuration / read-only write restriction**.
