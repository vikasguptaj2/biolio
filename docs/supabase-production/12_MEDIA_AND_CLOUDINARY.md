# 12 — Media Library & Cloudinary Integration

Biolio stores zero creator binary images inside Supabase Storage. **Cloudinary** hosts uploaded images; **Supabase PostgreSQL (`media_assets` & `media_upload_intents`)** is the authoritative ledger governing ownership, quotas, lifecycle, and moderation.

---

## 1. Upload & Ownership Flow

1. **Signed Upload Request (`/api/media/cloudinary/sign`):**
   - Calls `requireWorkspaceAccess({ minRole: "editor", module: "bio" })`.
   - Reserves intent via `reserve_media_upload(workspace_id, actor_id, purpose)` (`media_upload_intents`) and signs Cloudinary upload params server-side with `CLOUDINARY_API_SECRET`.
2. **Finalization (`/api/media/cloudinary/finalize`):**
   - Records validated Cloudinary metadata (`cloudinary_asset_id`, `cloudinary_public_id`, `secure_url`, `format`, `bytes`, `width`, `height`, `purpose`, `lifecycle_state`) in `public.media_assets`.
3. **External Video Links (`lib/video-links.ts`):**
   - Portfolio video items in `bio_gallery_items` store sanitized external links (`external_url`, `media_type`) validated on the server rather than uploading video blobs.
4. **Workspace Asset Library (`app/dashboard/media/page.tsx`, `/api/media/library`):**
   - Queries `getMediaLibrary(workspaceId, offset)` scoped to active workspace (`page_size = 100`) and links placements back into Studio Bio (`/dashboard/bio?asset=...`) or Content (`/dashboard/content?asset=...`).

---

## 2. Composite FK & Moderation Enforcement (`P1-08`)

- **Cross-Tenant Prevention:** Foreign keys `bio_profiles_avatar_media_id_workspace_id_fkey`, `bio_profiles_cover_media_id_workspace_id_fkey`, `bio_gallery_items_media_asset_id_workspace_id_fkey`, `bio_blog_posts_cover_media_id_workspace_id_fkey`, and `bio_collaborations_logo_media_id_workspace_id_fkey` all bind `(asset_id, workspace_id)` together.
- **Asset Moderation Gate (`P1-08`):** Updated `app/api/media/assets/[id]/route.ts` to query `select("handle,is_published,moderation_state")` from `bio_profiles` and explicitly require `profile.data.moderation_state === "normal"` before permitting public asset resolution/access.
- **Covering Indexes Added (`20261203153000`):** Added partial covering indexes for `bio_profiles (avatar_media_id, workspace_id)`, `(cover_media_id, workspace_id)`, `bio_gallery_items (media_asset_id, workspace_id)`, `bio_blog_posts (cover_media_id, workspace_id)`, `bio_collaborations (logo_media_id, workspace_id)`, and `media_assets (uploaded_by)`.
