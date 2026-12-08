import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { safeJsonLd } from "../lib/seo-jsonld.ts";
import { normalizeDatabaseSearchTerm } from "../lib/search-term.ts";

const root = process.cwd();
const read = (relativePath) => fs.readFileSync(path.join(root, relativePath), "utf8");

test("safeJsonLd escapes dangerous HTML script-closing characters safely", () => {
  const payload = {
    "@context": "https://schema.org",
    "@type": "Person",
    name: "Aria </script><script>alert('xss') & test",
  };
  const serialized = safeJsonLd(payload);
  assert.ok(!serialized.includes("</script>"));
  assert.ok(!serialized.includes("<"));
  assert.ok(!serialized.includes(">"));
  assert.ok(!serialized.includes("&"));
  assert.match(serialized, /\\u003c\/script\\u003e/);

  const reparsed = JSON.parse(serialized);
  assert.equal(reparsed.name, payload.name);
});

test("Dashboard layout disables search indexing, highlights active routes, and includes single main landmarks", () => {
  const layout = read("app/dashboard/layout.tsx");
  assert.match(layout, /index:\s*false/);
  assert.match(layout, /follow:\s*false/);
  assert.match(layout, /DashboardNavLink/);
  assert.match(layout, /href="#main-content"/);
  assert.match(layout, /Live site/);

  const overview = read("app/dashboard/page.tsx");
  assert.match(overview, /CopyWebsiteButton/);
  assert.match(overview, /Launch your portfolio/);
  assert.match(overview, /Some workspace summary metrics could not be loaded right now/);
  assert.match(overview, /Night Signal/);
  assert.match(overview, /Sticker Club/);
  assert.ok(!overview.includes("Tokyo Cyber"), "Dashboard must display Night Signal instead of internal name Tokyo Cyber");
  assert.ok(!overview.includes("Brutalist Raw"), "Dashboard must display Sticker Club instead of internal name Brutalist Raw");

  const adminLayout = read("app/admin/layout.tsx");
  assert.match(adminLayout, /index:\s*false/);
  assert.match(adminLayout, /follow:\s*false/);

  const mediaPage = read("app/dashboard/media/page.tsx");
  assert.ok(!/<main\b/.test(mediaPage), "Media page must not nest a second <main> inside DashboardLayout");
  assert.match(mediaPage, /px-4 py-6/);

  const bioPage = read("app/dashboard/bio/page.tsx");
  assert.match(bioPage, /px-4 py-6/);

  const contentPage = read("app/dashboard/content/page.tsx");
  assert.match(contentPage, /px-4 py-6/);
});

test("TipTap editor toolbar buttons expose accessible labels, pressed states, and contrast-safe wrapped footer", () => {
  const editor = read("components/blog/tiptap-editor.tsx");
  assert.match(editor, /role="toolbar"/);
  assert.match(editor, /aria-label="Article formatting"/);
  assert.match(editor, /aria-label="Bold"/);
  assert.match(editor, /aria-label="Heading 1"/);
  assert.match(editor, /aria-label="Insert Link"/);
  assert.match(editor, /aria-pressed=\{editor\.isActive\("bold"\)\}/);
  assert.match(editor, /flex-wrap items-center justify-between gap-2/);
});

test("Public portfolio, project, blog routes, and templates include SEO JSON-LD, mobile typography safety, and preview isolation", () => {
  const css = read("components/bio/template-renderers.module.css");
  assert.match(css, /\.name\s*\{[^}]*clamp\(2\.25rem,/);
  assert.match(css, /\.name\s*\{[^}]*overflow-wrap:\s*anywhere/);
  assert.match(css, /\.night\s+\.name\s*\{[^}]*clamp\(2\.5rem,/);
  assert.match(css, /\.sticker\s+\.name\s*\{[^}]*clamp\(2\.25rem,/);

  const draftFrame = read("components/bio/draft-preview-frame.tsx");
  assert.match(draftFrame, /frame\.body\.className\s*=\s*document\.body\.className/);

  const portfolioSite = read("components/bio/portfolio-site.tsx");
  assert.match(portfolioSite, /preview\s*\?\s*\(/);

  const handlePage = read("app/[handle]/page.tsx");
  assert.match(handlePage, /"@type":\s*"ProfilePage"/);
  assert.match(handlePage, /safeJsonLd\(/);
  assert.match(handlePage, /application\/ld\+json/);

  const workPage = read("app/[handle]/work/[id]/page.tsx");
  assert.match(workPage, /"@type":\s*"CreativeWork"/);
  assert.match(workPage, /safeJsonLd\(/);

  const blogPage = read("app/[handle]/blog/[slug]/page.tsx");
  assert.match(blogPage, /"@type":\s*"BlogPosting"/);
  assert.match(blogPage, /creatorAvatar/);
  assert.match(blogPage, /safeJsonLd\(/);
});

test("Inquiries API/UI and Analytics provide DB search, pagination, workspace unread counts, accessibility, sorting, and UTC disclosure", () => {
  const inquiriesApi = read("app/api/bio/inquiries/route.ts");
  assert.match(inquiriesApi, /unreadCount/);
  assert.match(inquiriesApi, /hasMore/);
  assert.match(inquiriesApi, /nextOffset/);
  assert.match(inquiriesApi, /\.or\(/);
  assert.match(inquiriesApi, /\.range\(offset,\s*offset \+ limit\)/);

  const inquiriesUi = read("app/dashboard/inquiries/page.tsx");
  assert.ok(!inquiriesUi.includes("` &bull;"), "Literal &bull; entity inside JS template string must be removed");
  assert.ok(!/useEffect\s*\(\(\)\s*=>\s*\{\s*setSelectedInquiry/.test(inquiriesUi), "setSelectedInquiry must live in interaction handlers, never in useEffect");
  assert.match(inquiriesUi, /AbortController/);
  assert.match(inquiriesUi, /requestSeqRef/);
  assert.match(inquiriesUi, /Load more inquiries/);
  assert.match(inquiriesUi, /Back to all inquiries/);
  assert.match(inquiriesUi, /aria-pressed=\{isSelected\}/);
  assert.match(inquiriesUi, /Opens your default email client/);

  const cloudinaryLib = read("lib/server/media/cloudinary.ts");
  assert.match(cloudinaryLib, /maxAttempts/);

  const purgeLib = read("lib/server/media/purge.ts");
  assert.match(purgeLib, /MEDIA_PURGE_DEADLINE_MS/);
  assert.match(purgeLib, /deadlineExceeded/);

  const adminUsersRoute = read("app/api/admin/users/route.ts");
  assert.match(adminUsersRoute, /hasMore/);
  assert.match(adminUsersRoute, /\.range\(offset,\s*offset \+ PAGE_SIZE\)/);

  const adminWorkspacesPage = read("app/admin/workspaces/page.tsx");
  assert.match(adminWorkspacesPage, /admin-workspace-search/);
  assert.match(adminWorkspacesPage, /\.range\(offset,\s*offset \+ PAGE_SIZE\)/);

  const adminModerationRoute = read("app/api/admin/moderation/route.ts");
  assert.match(adminModerationRoute, /hasMore/);
  assert.match(adminModerationRoute, /\.range\(offset,\s*offset \+ PAGE_SIZE\)/);

  const adminAuditPage = read("app/admin/audit/page.tsx");
  assert.match(adminAuditPage, /\.range\(offset,\s*offset \+ PAGE_SIZE\)/);

  const analyticsPage = read("app/dashboard/analytics/page.tsx");
  assert.match(analyticsPage, /linkClicks\.get\(b\.id\)/);
  assert.match(analyticsPage, /00:00 UTC/);

  assert.equal(
    normalizeDatabaseSearchTerm("ops_mxee42r8hjnm, (admin)*%"),
    "ops_mxee42r8hjnm admin",
    "DB search normalization must preserve underscores in creator handles while stripping operators",
  );
});
