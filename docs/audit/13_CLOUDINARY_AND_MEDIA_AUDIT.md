# 13 — Cloudinary & Media Lifecycle Audit (§7.9)

## 1. End-to-End Image Upload Pipeline Verification

Traced `components/media/*` -> `POST /api/media/cloudinary/sign` -> Browser direct upload to Cloudinary -> `POST /api/media/cloudinary/finalize` -> `lib/server/bio/studio.ts` -> `GET /api/media/assets/[id]`:

1. **Ticket Reservation & Authorization (`/api/media/cloudinary/sign:15-79`):**
   - Verifies same-origin (`verifySameOrigin`) and active workspace `editor` access (`bio` module unlocked).
   - Validates `purpose` against `{"avatar", "cover", "gallery", "blog_cover", "collab_logo"}` and explicitly rejects `resourceType === "video"` (`422 VIDEO_LINK_REQUIRED`).
   - Calls Postgres RPC `reserve_media_upload(p_workspace, p_actor, p_purpose)` to generate a UUID upload ticket inside `media_upload_intents` enforcing an hourly workspace quota (`429` if exhausted).
   - Signs deterministic server parameters (`allowed_formats=jpg,jpeg,png,webp,avif`, `folder=biolio/workspaces/{workspaceId}/{purpose}`, `overwrite=false`, `public_id=asset_{ticketHex}`, `type=authenticated`) with SHA-1 Cloudinary signature (`maxBytes: 10MB`).
   - **Positive Finding:** Client cannot alter destination folder, delivery type (`authenticated`), or overwrite existing assets without invalidating the server HMAC/SHA-1 signature.

2. **Server Metadata Verification & Registration (`/api/media/cloudinary/finalize:28-153`):**
   - Verifies reservation ticket exists in `media_upload_intents` (`< 24h`), belongs to `(workspace_id, actor_id, purpose)`.
   - Independently fetches authoritative asset metadata directly from Cloudinary Admin API (`https://api.cloudinary.com/v1_1/{cloudName}/resources/image/authenticated/{publicId}`) using Basic Auth & `8s` AbortSignal timeout — **zero trust in client-reported MIME, dimensions, or URLs**.
   - Validates `asset_folder` ownership (`expectedFolder`), `resource_type`, `format`, `bytes`, width/height, and saves `media_assets`.

3. **Workspace Reference Verification (`lib/server/bio/studio.ts:350-380`, `lib/server/media/library.ts`):**
   - Saving avatar, cover, gallery items, collaboration logos, blog covers, or inline Tiptap images checks `media_assets` by `workspace_id`, `purpose`, `lifecycle_state IN ('finalized','published')`, preventing cross-tenant asset theft via guessed UUIDs.
   - `getMediaLibrary` classifies each asset as `"Used on live site"`, `"Used in draft"`, or `"Unused"`.

---

## 2. Confirmed Defects & Operational Gaps

| ID | Severity | Finding & Evidence |
| :--- | :--- | :--- |
| **`P1-08`** | High | **Public Portfolio Image Delivery Disables CDN/Browser Caching & Misses Explicit Moderation Check (`app/api/media/assets/[id]/route.ts:9,22-43`):** (a) Every image on every public creator website routes through `/api/media/assets/[id]` with response header `Cache-Control: private, no-store` (`line 9`). Zero Cloudflare/Vercel/browser caching means every visitor reload re-fetches full raw bytes from Cloudinary -> Next.js serverless function (`12s` timeout) -> visitor, multiplying serverless egress/invocation latency and disabling responsive width/WebP Cloudinary transforms (`w_`, `f_auto`, `q_auto`). (b) Line `22` queries `bio_profiles.select("handle,is_published")` without `moderation_state`; it currently relies indirectly on `liveImageReferences` calling `public_get_bio` (fail-safe today, fragile defense-in-depth). |
| **`P2-10`** | Medium | **Orphaned Upload Cleanup & Cloudinary Deletion Unverified / Incomplete:** Expired unused `media_assets` or unused `media_upload_intents` accumulate over time without an active scheduled Cloudinary Destroy worker inside `/api/jobs/purge` verified against live Cloudinary API; live uploads/deletions are strictly **Blocked by read-only restriction**. |
