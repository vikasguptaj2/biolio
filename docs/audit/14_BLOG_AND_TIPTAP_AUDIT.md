# 14 — Blog & Tiptap CMS Audit (§7.10)

## 1. Architecture & Rich-Text Pipeline Inspection
- **Editor Component (`components/blog/tiptap-editor.tsx`):** Uses `@tiptap/react@2.27.3` with `StarterKit` (Headings 1–3, lists, blockquote, codeBlock), `Underline`, `Highlight`, `TextAlign`, `Link`, `Image`, `Youtube`, `Table` (`TableRow`, `TableCell`, `TableHeader`), and `Placeholder`. `immediatelyRender: false` avoids React 19 SSR hydration mismatches.
- **Server Validation & Sanitization (`lib/server/blog/tiptap-server.ts`, `lib/server/sanitize/html.ts`):**
  - Enforces root `type === "doc"`, max tree depth `10`, max nodes `2,000`.
  - Allowlists exact node types (`ALLOWED_TIPTAP_NODES`) and marks (`ALLOWED_TIPTAP_MARKS`), explicitly stripping `javascript:`, `data:`, and `vbscript:` links (`lines 98-107`).
  - Validates images against `articleImageSource()` (`/api/media/assets/:uuid` or `res.cloudinary.com/.../image/upload/`) and YouTube embeds via `parsePublicVideoLink` (`youtube-nocookie.com`).
  - Server compiles Tiptap JSON -> sanitized HTML (`sanitized_html`) + extracted plain text (`content_text` for PostgreSQL `gin` FTS index `idx_bio_blog_posts_fts`) + 200 WPM reading time calculation.
  - Supports fallback `LegacyMarkdownContent` for legacy posts while prioritizing Tiptap JSON.
- **Tenant & Publication Boundaries:** Blog posts are saved inside `save_bio_studio` (checking `canUseBlogPublishing`, draft quota limits excluding archived posts, and `blog_cover` ownership), and visitors can read only posts embedded in the immutable `bio_published_versions.snapshot_payload`.

---

## 2. Confirmed Defects & Gaps

| ID | Severity | Finding & Evidence |
| :--- | :--- | :--- |
| **`P0-06`** | Critical | **Blog Article 404 Returns HTTP `200 OK` (`app/[handle]/blog/[slug]/page.tsx:59-86`):** `BlogPostPage` wraps `BlogPostContent` inside `<Suspense fallback={<BlogPostSkeleton />}>`, calling `notFound()` only after async lookup. Unmatched article slugs emit `200 OK` headers before streaming an inline 404 body. |
| **`P1-10`** | High | **Missing `blogPostId` in Blog View Analytics (`app/[handle]/blog/[slug]/page.tsx:92-97`) & Tiptap Image Prompt Bug (`components/blog/tiptap-editor.tsx:130-143`):** (a) `recordAnalyticsEvent` records `eventType: "bio.blog_view"` **without passing `blogPostId: post.id`**, making per-article analytics attribution impossible (notice `idx_analytics_events_blog_time` index reports unused). (b) If `TiptapEditor` runs without `onImageUploadRequest`, `addImage` uses `window.prompt("Enter image URL (https://...):")` accepting arbitrary `https://` hosts that fail server `articleImageSource()` (`lib/blog-media.ts:21-30`), rejecting article saves with `"Choose an uploaded image from your media library."` |

*Runtime Interactive Editing Test:* **Blocked by authentication / write prohibition** (0 rows in live `public.bio_blog_posts`).
