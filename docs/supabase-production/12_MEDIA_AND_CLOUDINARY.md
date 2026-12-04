# 12 — Media Library & Cloudinary Integration

Biolio stores zero creator binary images inside Supabase Storage. **Cloudinary** hosts uploaded images; **Supabase PostgreSQL (`media_assets` & `media_upload_intents`)** is the authoritative ledger governing ownership, quotas, lifecycle, and moderation.

---

## 1. Upload & Ownership Flow

1. **Signed Upload Request (`POST /api/media/cloudinary/sign`):**
   - Calls `verifySameOrigin` + `requireWorkspaceAccess({ minRole: "editor", module: "bio" })`.
   - Rejects video uploads (`422 VIDEO_LINK_REQUIRED`).
   - Reserves an hourly quota ticket via `reserve_media_upload(p_workspace, p_actor, p_purpose)` (`media_upload_intents`, 40/hr workspace cap) and signs `type=authenticated`, image-only (`jpg,jpeg,png,webp,avif`, 10MB max), workspace-scoped folder `biolio/workspaces/{workspaceId}/{purpose}` using `CLOUDINARY_API_SECRET`.
2. **Server Metadata Finalization (`POST /api/media/cloudinary/finalize`):**
   - Fetches authoritative metadata from Cloudinary Admin API (`8s` timeout) before recording `media_assets` (`delivery_type = 'authenticated'`, `secure_url = '/api/media/assets/' || id`).
3. **External Video Links (`lib/video-links.ts`):**
   - Portfolio videos store external URLs (`media_type = 'video_embed'`); only YouTube (`youtube-nocookie.com`), Vimeo (`player.vimeo.com`), and Google Drive (`drive.google.com`) render embedded players; all other validated URLs render as outbound links.
4. **Workspace Asset Library (`app/dashboard/media/page.tsx`, `/api/media/library`):**
   - Calls `getMediaLibrary(workspaceId, offset)` categorizing each finalized image as `"Used on live site"`, `"Used in draft"`, or `"Unused"`.

---

## 2. Composite FK, Moderation & Legacy Delivery Boundary (`P1-08`, `P2-10`)

- **Cross-Tenant Prevention:** Composite FKs (`(avatar_media_id, workspace_id)`, `(cover_media_id, workspace_id)`, `(media_asset_id, workspace_id)`, `(logo_media_id, workspace_id)`) bind media strictly to the owning workspace.
- **Public Image Proxy & Moderation Gate (`app/api/media/assets/[id]/route.ts`):**
  - Verifies `.eq("delivery_type", "authenticated")`, checks `bio_profiles.is_published && moderation_state === "normal"` + `liveImageReferences` before signing ephemeral Cloudinary URLs (`Cache-Control: private, no-store`, `X-Content-Type-Options: nosniff`).
  - **Pre-`034` Upload Compatibility Note:** Two historical unattached `media_assets` rows in live DB (`868c8526-9bdb-45b6-a8e5-e42054d6e3b1` avatar, `45c76974-647a-4f33-8c4c-b5ef258af872` cover) retain `delivery_type = 'upload'` with direct HTTPS `secure_url` (`https://res.cloudinary.com/.../image/upload/...`), intentionally excluded from `/api/media/assets/[id]` proxy signing (which strictly requires `delivery_type = 'authenticated'`).
- **Covering FK Indexes:** Partial asset FK indexes were added in `20261203153000`; `media_upload_intents(actor_id)` FK index (`idx_fk_media_upload_intents_actor`) is added in `20261204150000`, and `/api/jobs/purge` now prunes stale `media_upload_intents` (`> 24h`) automatically (`P1-08` CDN proxy caching & `P2-10` Cloudinary orphan asset destruction remain tracked for Phase 2).
