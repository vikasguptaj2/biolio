# 13 — Blog & Content Persistence (`bio_blog_posts`)

Biolio's creator editorial engine uses structured TipTap JSON validation on the server paired with sanitized HTML rendering before persisting into `public.bio_blog_posts`.

---

## 1. Storage Schema & Constraints (`bio_blog_posts`)

| Column Group | Fields | Role |
| :--- | :--- | :--- |
| **Tenant & Site Linkage** | `id`, `workspace_id`, `bio_profile_id`, `cover_media_id` | Composite FKs bind post and optional cover asset to the creator workspace |
| **Canonical Document** | `content_json`, `content_schema_version`, `content_markdown`, `content_text` | Canonical structured TipTap AST plus searchable text/markdown representations |
| **Safe Render Output** | `sanitized_html`, `reading_time_minutes` | Server-generated HTML passed through `sanitizeHtml` prior to storage/display |
| **Publishing & SEO** | `title`, `slug`, `excerpt`, `category`, `status` (`content_status`), `published_at`, `seo_title`, `seo_description` | Controls `draft` / `published` / `archived` / `soft_hidden` visibility and public route slug |

---

## 2. Server Validation & XSS Defense (`lib/server/blog/tiptap-server.ts`)

`validateTiptapJson(doc)` enforces strict structural limits before generating HTML:
- Root node must be `type: "doc"`.
- Maximum tree nesting depth: `10`.
- Maximum total nodes: `2000`.
- Strict allowlists for `ALLOWED_TIPTAP_NODES` (`doc`, `paragraph`, `heading`, `text`, `bulletList`, `orderedList`, `listItem`, `blockquote`, `codeBlock`, `horizontalRule`, `hardBreak`, `image`, `youtube`, `table*`) and `ALLOWED_TIPTAP_MARKS` (`bold`, `italic`, `underline`, `strike`, `code`, `link`, `highlight`).
- Rejects dangerous link/image protocols (`javascript:`, `data:`, `vbscript:`) and strips unsafe attributes via `sanitizeHtml`.

---

## 3. Public Delivery & View Telemetry (`P0-06`, `P1-10`)

- `app/[handle]/blog/[slug]/page.tsx` resolves creator/post availability directly (outside `<Suspense>`, `export const instant = false;`) so missing/draft posts return HTTP `404 Not Found`.
- Unified handle regex `{2,29}` matches onboarding and public profile routing.
- Page view analytics now attach `blogPostId: post.id` (`P1-10`) so creator dashboards measure per-article readership accurately.
