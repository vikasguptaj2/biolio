# 13 — Blog & Content Persistence (`bio_blog_posts`)

Biolio's creator editorial engine validates canonical TipTap JSON server-side and stores sanitized HTML in `public.bio_blog_posts` alongside plain text for full-text indexing and reading-time calculation.

---

## 1. Storage Schema & Constraints (`bio_blog_posts`)

| Column Group | Fields | Role |
| :--- | :--- | :--- |
| **Tenant & Site Linkage** | `id`, `workspace_id`, `bio_profile_id`, `cover_media_id` | Composite FKs bind each post and optional cover asset strictly to the creator workspace; `idx_fk_bio_blog_posts_profile_workspace` added in `20261204150000` |
| **Canonical Document** | `content_json`, `content_schema_version`, `content_markdown`, `content_text` | Canonical structured TipTap AST plus plain-text/markdown representations (`extractPlainTextFromTiptapJson`) |
| **Safe Render Output** | `sanitized_html`, `reading_time_minutes` | Server-rendered HTML passed through `sanitizeHtml` prior to persistence (`renderTiptapJsonToHtml`) and `200 wpm` estimate (`calculateReadingTimeMinutes`) |
| **Publishing & SEO** | `title`, `slug`, `excerpt`, `category`, `status` (`content_status`), `published_at`, `seo_title`, `seo_description` | Controls `draft` / `published` / `archived` visibility and public route slug |

---

## 2. Server Validation & XSS Defense (`tiptap-server.ts`, `html.ts`, `tiptap-content.tsx`)

1. **`validateTiptapJson(doc)` (`lib/server/blog/tiptap-server.ts`):**
   - Requires root node `type: "doc"`.
   - Enforces max tree nesting depth `10` and max total nodes `2000`.
   - Restricts nodes to `ALLOWED_TIPTAP_NODES` (`doc`, `paragraph`, `heading`, `text`, `bulletList`, `orderedList`, `listItem`, `blockquote`, `codeBlock`, `horizontalRule`, `hardBreak`, `image`, `youtube`, `table`, `tableRow`, `tableCell`, `tableHeader`) and marks to `ALLOWED_TIPTAP_MARKS` (`bold`, `italic`, `underline`, `strike`, `code`, `link`, `highlight`).
   - Validates image sources via `articleImageSource`, YouTube embeds via `parsePublicVideoLink` (`youtube-nocookie.com`), and rejects `javascript:`, `data:`, and `vbscript:` links.
2. **Hardened Server HTML Sanitizer (`lib/server/sanitize/html.ts`):**
   - Strips dangerous elements (`script`, `style`, `iframe`, `object`, `embed`, `applet`, `form`, `svg`, `math`, `base`, `link`, `meta`, etc.) and uses an explicit per-tag attribute parser (`extractTagAttributes` + `normalizeSafeAttrUrl`) that decodes numeric/hex HTML entities and removes control/whitespace characters before protocol checking—blocking unquoted, entity-encoded, or attribute-smuggled `on*` / `javascript:` XSS vectors cleanly while enforcing `rel="noopener noreferrer"` and safe image/link attributes.
3. **Client Renderer & Image Upload Parity (`components/blog/tiptap-content.tsx`, `components/blog/tiptap-editor.tsx`):**
   - `TiptapContent` validates links/HTTPS media (`safeHttpsUrl`, `safeLink`) and renders YouTube embeds strictly via `youtube-nocookie.com`; in `tiptap-editor.tsx`, the image button is disabled when `onImageUploadRequest` is absent instead of falling back to arbitrary image URL prompts.

---

## 3. Public Delivery & View Telemetry (`P0-06`, `P1-10`, `S18`)

- `app/[handle]/blog/[slug]/page.tsx` sets `export const instant = false;` without outer `<Suspense>`, returning HTTP `404 Not Found` immediately for invalid/missing/unpublished posts (backed by `proxy.ts` pre-stream HTTP `404` checks).
- Unified creator handle regex `/^[a-z0-9][a-z0-9_-]{2,29}$/` matches onboarding and public profile routing.
- Page view analytics schedule non-blocking `after(() => recordAnalyticsEvent({ ..., blogPostId: post.id, eventType: "bio.blog_view" }))`.
- Migration `20261204150000` revokes residual unused `anon` column `SELECT` grants on `public.bio_blog_posts` (all public reads flow exclusively through `public.public_get_bio` and `public.public_list_bio_pages`).
