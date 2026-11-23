import { NextRequest, NextResponse } from "next/server";
import { BIO_TEMPLATES, DEFAULT_BIO_TEMPLATE_ID, resolveBioTemplate } from "@/lib/design-tokens";
import { calculateReadingTimeMinutes, extractPlainTextFromTiptapJson, renderTiptapJsonToHtml, validateTiptapJson } from "@/lib/server/blog/tiptap-server";
import { markdownToSafeHtml } from "@/lib/server/sanitize/html";
import { normalizePublicHttpsUrl, parsePublicVideoLink } from "@/lib/video-links";
import { createAdminClient } from "@/lib/supabase/admin";
import { handleRouteError, requireWorkspaceAccess, RouteAccessError, verifySameOrigin } from "@/lib/server/http/guard";

const SECTION_ORDER = ["links", "featured_work", "gallery", "collaborations", "blog", "about", "contact"] as const;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
type JsonRecord = Record<string, unknown>;

function has(body: JsonRecord, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(body, key);
}

function stringValue(value: unknown, maxLength: number, fallback = ""): string {
  return (typeof value === "string" ? value : fallback).trim().slice(0, maxLength);
}

function nullableString(body: JsonRecord, key: string, maxLength: number): string | null {
  return has(body, key) ? stringValue(body[key], maxLength) || null : null;
}

function parseBody(raw: string): JsonRecord {
  try {
    const parsed: unknown = JSON.parse(raw || "{}");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Invalid JSON object");
    return parsed as JsonRecord;
  } catch {
    throw new RouteAccessError(400, "INVALID_BODY", "Studio update must be a valid JSON object.");
  }
}

function sectionVisibility(value: unknown, fallback: unknown): Record<string, boolean> {
  const source = value && typeof value === "object" && !Array.isArray(value)
    ? value as JsonRecord
    : fallback && typeof fallback === "object" && !Array.isArray(fallback)
      ? fallback as JsonRecord
      : {};
  return Object.fromEntries(SECTION_ORDER.map((key) => [key, typeof source[key] === "boolean" ? source[key] : true]));
}

function sectionOrder(value: unknown, fallback: unknown): string[] {
  const source = Array.isArray(value) ? value : Array.isArray(fallback) ? fallback : [];
  const allowed = new Set<string>(SECTION_ORDER);
  return [...new Set(source.filter((key): key is string => typeof key === "string" && allowed.has(key))), ...SECTION_ORDER]
    .filter((key, index, all) => all.indexOf(key) === index);
}

function normalizeLinkUrl(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const raw = input.trim();
  if (/^mailto:[^\s@]+@[^\s@]+\.[^\s@]+$/i.test(raw) && !/[\r\n]/.test(raw)) return raw;
  if (/^tel:\+?[\d().\s-]{5,32}$/i.test(raw) && !/[\r\n]/.test(raw)) return raw;
  return normalizePublicHttpsUrl(raw);
}

function normalizeHandleId(value: unknown): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string" || !UUID.test(value)) {
    throw new RouteAccessError(422, "VALIDATION_ERROR", "One of the content item references is invalid. Reload the editor and try again.");
  }
  return value;
}

async function ensureProfile(db: ReturnType<typeof createAdminClient>, access: Awaited<ReturnType<typeof requireWorkspaceAccess>>) {
  const { data, error } = await db.from("bio_profiles").select("*").eq("workspace_id", access.workspaceId).maybeSingle();
  if (error) throw new RouteAccessError(503, "BIO_UNAVAILABLE", "Your creator website could not be loaded. Please retry shortly.");
  if (data) return data;

  const { data: created, error: insertError } = await db
    .from("bio_profiles")
    .insert({ workspace_id: access.workspaceId, handle: access.workspaceSlug, display_name: access.workspaceName, template_id: DEFAULT_BIO_TEMPLATE_ID })
    .select("*")
    .single();
  if (!insertError && created) return created;

  // A parallel first request may have created the unique workspace profile.
  const { data: racedProfile, error: rereadError } = await db.from("bio_profiles").select("*").eq("workspace_id", access.workspaceId).maybeSingle();
  if (rereadError || !racedProfile) throw new RouteAccessError(503, "BIO_UNAVAILABLE", "Your creator website could not be initialized. Please retry shortly.");
  return racedProfile;
}

export async function getBioStudio() {
  try {
    const access = await requireWorkspaceAccess({ minRole: "editor", module: "bio" });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const db = createAdminClient() as any;
    const profile = await ensureProfile(db, access);
    const [linksResult, galleryResult, collaborationsResult, postsResult, inquiriesResult, versionsResult, mediaResult] = await Promise.all([
      db.from("bio_links").select("*").eq("workspace_id", access.workspaceId).order("position", { ascending: true }),
      db.from("bio_gallery_items").select("*").eq("workspace_id", access.workspaceId).order("position", { ascending: true }),
      db.from("bio_collaborations").select("*").eq("workspace_id", access.workspaceId).order("position", { ascending: true }),
      db.from("bio_blog_posts").select("*").eq("workspace_id", access.workspaceId).order("created_at", { ascending: false }),
      db.from("bio_contact_submissions").select("*").eq("workspace_id", access.workspaceId).order("created_at", { ascending: false }).limit(30),
      db.from("bio_published_versions").select("id, version_number, published_at").eq("workspace_id", access.workspaceId).order("version_number", { ascending: false }).limit(5),
      (() => {
        const ids = [profile.avatar_media_id, profile.cover_media_id].filter((id: unknown): id is string => typeof id === "string" && UUID.test(id));
        return ids.length
          ? db.from("media_assets").select("id, purpose, resource_type, secure_url").eq("workspace_id", access.workspaceId).eq("resource_type", "image").in("lifecycle_state", ["finalized", "published"]).in("id", ids)
          : Promise.resolve({ data: [], error: null });
      })(),
    ]);
    if ([linksResult, galleryResult, collaborationsResult, postsResult, inquiriesResult, versionsResult, mediaResult].some((result) => result.error)) {
      throw new RouteAccessError(503, "BIO_UNAVAILABLE", "Your creator website data could not be loaded. Please retry shortly.");
    }
    const assetUrl = (id: unknown, purpose: "avatar" | "cover") =>
      mediaResult.data?.find((asset: { id: string; purpose: string }) => asset.id === id && asset.purpose === purpose)?.secure_url || null;

    return NextResponse.json({
      ok: true,
      workspace: { id: access.workspaceId, name: access.workspaceName, slug: access.workspaceSlug, role: access.role },
      entitlements: access.entitlements,
      profile: { ...profile, template_id: resolveBioTemplate(profile.template_id).id, avatar_url: assetUrl(profile.avatar_media_id, "avatar"), cover_url: assetUrl(profile.cover_media_id, "cover") },
      links: linksResult.data || [],
      gallery: galleryResult.data || [],
      collaborations: collaborationsResult.data || [],
      blogPosts: postsResult.data || [],
      inquiries: inquiriesResult.data || [],
      versions: versionsResult.data || [],
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return handleRouteError(error);
  }
}

function normalizeLinks(value: unknown): JsonRecord[] {
  if (!Array.isArray(value) || value.length > 100) throw new RouteAccessError(422, "VALIDATION_ERROR", "Links must be a list of 100 items or fewer.");
  return value.map((raw, index) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new RouteAccessError(422, "VALIDATION_ERROR", "A link entry is invalid.");
    const item = raw as JsonRecord;
    const url = normalizeLinkUrl(item.url);
    if (!url) throw new RouteAccessError(422, "INVALID_LINK_URL", "Each link needs a valid HTTPS, email, or telephone address.");
    const id = normalizeHandleId(item.id);
    return {
      ...(id ? { id } : {}),
      title: stringValue(item.title ?? item.name, 120, "Featured Link") || "Featured Link",
      url,
      icon: stringValue(item.icon, 8, "↗") || "↗",
      link_type: ["standard", "social", "featured", "cta"].includes(String(item.link_type)) ? item.link_type : "standard",
      platform: stringValue(item.platform, 80) || null,
      is_visible: item.is_visible !== false,
      is_featured: Boolean(item.is_featured),
      position: index,
    };
  });
}

function normalizeGallery(value: unknown, verifiedAssets: Map<string, { secure_url: string; resource_type: string }>): JsonRecord[] {
  if (!Array.isArray(value) || value.length > 200) throw new RouteAccessError(422, "VALIDATION_ERROR", "Portfolio items must be a list of 200 items or fewer.");
  return value.map((raw, index) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new RouteAccessError(422, "VALIDATION_ERROR", "A portfolio item is invalid.");
    const item = raw as JsonRecord;
    const mediaType = item.media_type === "video_embed" ? "video_embed" : "image";
    const mediaAssetId = typeof item.media_asset_id === "string" && item.media_asset_id.trim() ? item.media_asset_id.trim() : null;
    let externalUrl: string | null;
    if (mediaAssetId) {
      const asset = verifiedAssets.get(mediaAssetId);
      if (!asset || asset.resource_type !== "image" || mediaType !== "image") {
        throw new RouteAccessError(422, "INVALID_MEDIA_REFERENCE", "A portfolio image must be a finalized image uploaded to this workspace.");
      }
      externalUrl = asset.secure_url;
    } else if (mediaType === "video_embed") {
      externalUrl = parsePublicVideoLink(item.external_url || item.media_url)?.canonicalUrl || null;
      if (!externalUrl) throw new RouteAccessError(422, "INVALID_VIDEO_LINK", "Add a valid HTTPS link to the video hosted by its original platform.");
    } else {
      externalUrl = normalizePublicHttpsUrl(item.external_url || item.media_url);
      if (!externalUrl) throw new RouteAccessError(422, "MISSING_MEDIA_URL", "Upload an image or add a valid public image URL for each portfolio item.");
    }
    const id = normalizeHandleId(item.id);
    return {
      ...(id ? { id } : {}),
      title: stringValue(item.title, 120, "Selected Work") || "Selected Work",
      caption: stringValue(item.caption, 500) || null,
      category: stringValue(item.category, 80, "All work") || "All work",
      media_type: mediaType,
      external_url: externalUrl,
      media_asset_id: mediaAssetId,
      is_featured: Boolean(item.is_featured),
      position: index,
    };
  });
}

function normalizeCollaborations(value: unknown): JsonRecord[] {
  if (!Array.isArray(value) || value.length > 100) throw new RouteAccessError(422, "VALIDATION_ERROR", "Collaborations must be a list of 100 items or fewer.");
  return value.map((raw, index) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new RouteAccessError(422, "VALIDATION_ERROR", "A collaboration entry is invalid.");
    const item = raw as JsonRecord;
    const caseStudyInput = stringValue(item.case_study_url, 2_048);
    const caseStudyUrl = caseStudyInput ? normalizePublicHttpsUrl(caseStudyInput) : null;
    if (caseStudyInput && !caseStudyUrl) throw new RouteAccessError(422, "INVALID_CASE_STUDY_URL", "Collaboration links must use a valid HTTPS address.");
    const id = normalizeHandleId(item.id);
    return {
      ...(id ? { id } : {}),
      brand_name: stringValue(item.brand_name, 100, "Brand Partner") || "Brand Partner",
      category: stringValue(item.category, 60, "Campaign") || "Campaign",
      collab_year: stringValue(item.collab_year, 10) || new Date().getFullYear().toString(),
      campaign_title: stringValue(item.campaign_title ?? item.role_title, 120, "Creative Partner") || "Creative Partner",
      campaign_summary: stringValue(item.campaign_summary ?? item.summary, 1_000) || null,
      case_study_url: caseStudyUrl,
      is_featured: Boolean(item.is_featured),
      position: index,
    };
  });
}

function normalizeBlogPosts(value: unknown): JsonRecord[] {
  if (!Array.isArray(value) || value.length > 100) throw new RouteAccessError(422, "VALIDATION_ERROR", "Stories must be a list of 100 items or fewer.");
  const slugs = new Set<string>();
  return value.map((raw, index) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new RouteAccessError(422, "VALIDATION_ERROR", "A story entry is invalid.");
    const item = raw as JsonRecord;
    const title = stringValue(item.title, 180, "Untitled Story") || "Untitled Story";
    const slug = stringValue(item.slug || title, 80).toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "") || "story-" + (index + 1);
    if (slugs.has(slug)) throw new RouteAccessError(422, "DUPLICATE_STORY_SLUG", "Each story must have a unique URL slug.");
    slugs.add(slug);
    const status = ["draft", "published", "archived"].includes(String(item.status)) ? String(item.status) : "draft";
    const document = item.content_json && typeof item.content_json === "object" && !Array.isArray(item.content_json)
      ? item.content_json as Record<string, unknown>
      : {};
    const hasDocument = Object.keys(document).length > 0;
    if (hasDocument) {
      const validation = validateTiptapJson(document);
      if (!validation.valid) throw new RouteAccessError(422, "INVALID_STORY_CONTENT", validation.error || "Story content is invalid.");
    }
    const markdown = stringValue(item.content_markdown ?? item.body_markdown, 100_000);
    const contentText = (hasDocument ? extractPlainTextFromTiptapJson(document) : stringValue(item.content_text, 100_000)) || markdown.replace(/<[^>]+>/g, " ").trim();
    const safeHtml = hasDocument ? renderTiptapJsonToHtml(document) : markdownToSafeHtml(markdown);
    const id = normalizeHandleId(item.id);
    const coverMediaId = item.cover_media_id ? normalizeHandleId(item.cover_media_id) : undefined;
    return {
      ...(id ? { id } : {}),
      title,
      slug,
      category: stringValue(item.category, 80, "CREATIVE NOTES").toUpperCase() || "CREATIVE NOTES",
      excerpt: stringValue(item.excerpt, 400) || null,
      content_markdown: markdown,
      content_json: hasDocument ? document : {},
      content_text: contentText,
      content_schema_version: 1,
      sanitized_html: safeHtml,
      reading_time_minutes: calculateReadingTimeMinutes(contentText),
      status,
      published_at: typeof item.published_at === "string" ? item.published_at : null,
      seo_title: stringValue(item.seo_title, 120) || null,
      seo_description: stringValue(item.seo_description, 300) || null,
      ...(coverMediaId ? { cover_media_id: coverMediaId } : {}),
    };
  });
}

export async function saveBioStudio(request: NextRequest) {
  try {
    verifySameOrigin(request);
    const access = await requireWorkspaceAccess({ minRole: "editor", module: "bio" });
    const raw = await request.text();
    if (new TextEncoder().encode(raw).byteLength > 1_000_000) throw new RouteAccessError(413, "REQUEST_TOO_LARGE", "Studio update is too large.");
    const body = parseBody(raw);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const db = createAdminClient() as any;
    const profile = await ensureProfile(db, access);
    const expectedDraftVersion = Number(body.expectedDraftVersion);
    if (!Number.isSafeInteger(expectedDraftVersion) || expectedDraftVersion < 1) {
      throw new RouteAccessError(422, "DRAFT_VERSION_REQUIRED", "Reload your website editor before saving these changes.");
    }

    const profileFields: JsonRecord = {};
    if (has(body, "displayName")) profileFields.display_name = stringValue(body.displayName, 80) || access.workspaceName;
    if (has(body, "tagline")) profileFields.tagline = nullableString(body, "tagline", 120);
    if (has(body, "shortBio")) profileFields.short_bio = nullableString(body, "shortBio", 160);
    if (has(body, "aboutStory")) profileFields.about_story = nullableString(body, "aboutStory", 2_500);
    if (has(body, "category")) profileFields.category = stringValue(body.category, 80, "Creator") || "Creator";
    if (has(body, "location")) profileFields.location = nullableString(body, "location", 80);
    if (has(body, "templateId")) {
      const templateId = stringValue(body.templateId, 80);
      if (!BIO_TEMPLATES.some((template) => template.id === templateId)) throw new RouteAccessError(422, "INVALID_TEMPLATE", "Choose a supported website template.");
      profileFields.template_id = templateId;
    }
    if (has(body, "allowIndexing")) profileFields.allow_indexing = Boolean(body.allowIndexing);
    if (has(body, "seoTitle")) profileFields.seo_title = nullableString(body, "seoTitle", 120);
    if (has(body, "seoDescription")) profileFields.seo_description = nullableString(body, "seoDescription", 300);
    if (has(body, "sectionsVisibility")) profileFields.sections_visibility = sectionVisibility(body.sectionsVisibility, profile.sections_visibility);
    if (has(body, "sectionOrder")) profileFields.section_order = sectionOrder(body.sectionOrder, profile.section_order);
    if (has(body, "creatorMetrics") && Array.isArray(body.creatorMetrics)) {
      profileFields.creator_metrics = body.creatorMetrics.slice(0, 20).map((metric) => {
        const item = metric && typeof metric === "object" && !Array.isArray(metric) ? metric as JsonRecord : {};
        return { platform: stringValue(item.platform, 40), label: stringValue(item.label, 60), value: stringValue(item.value, 40) };
      });
    }

    const avatarId = has(body, "avatarMediaId") ? normalizeHandleId(body.avatarMediaId) || null : profile.avatar_media_id;
    const coverId = has(body, "coverMediaId") ? normalizeHandleId(body.coverMediaId) || null : profile.cover_media_id;
    const mediaIds = [...new Set([avatarId, coverId].filter((id): id is string => typeof id === "string"))];
    const { data: profileAssets, error: profileAssetsError } = mediaIds.length
      ? await db.from("media_assets").select("id, purpose, secure_url").eq("workspace_id", access.workspaceId).eq("resource_type", "image").in("lifecycle_state", ["finalized", "published"]).in("id", mediaIds)
      : { data: [], error: null };
    const profileAssetMap = new Map<string, { purpose: string; secure_url: string }>((profileAssets || []).map((asset: { id: string; purpose: string; secure_url: string }) => [asset.id, asset]));
    for (const [id, purpose] of [[avatarId, "avatar"], [coverId, "cover"]] as const) {
      if (id && (profileAssetsError || profileAssetMap.get(id)?.purpose !== purpose)) {
        throw new RouteAccessError(422, "INVALID_MEDIA_REFERENCE", "Choose a finalized image uploaded for the matching profile field.");
      }
    }
    if (has(body, "avatarMediaId")) profileFields.avatar_media_id = avatarId;
    if (has(body, "coverMediaId")) profileFields.cover_media_id = coverId;
    const themeInput = body.themeConfig && typeof body.themeConfig === "object" && !Array.isArray(body.themeConfig) ? body.themeConfig as JsonRecord : {};
    const nextTheme: JsonRecord = { ...((profile.theme_config as JsonRecord) || {}), ...themeInput };
    if (has(body, "avatarMediaId")) nextTheme.avatar_url = avatarId ? profileAssetMap.get(avatarId)?.secure_url : null;
    if (has(body, "coverMediaId")) nextTheme.cover_url = coverId ? profileAssetMap.get(coverId)?.secure_url : null;
    if (has(body, "showBiolioBranding")) nextTheme.show_biolio_branding = access.entitlements.canRemoveBiolioBranding ? Boolean(body.showBiolioBranding) : true;
    if (Object.keys(themeInput).length || has(body, "avatarMediaId") || has(body, "coverMediaId") || has(body, "showBiolioBranding")) profileFields.theme_config = nextTheme;

    const providedLinks = has(body, "links") ? normalizeLinks(body.links) : null;
    let normalizedGallery: JsonRecord[] | null = null;
    if (has(body, "gallery")) {
      if (!Array.isArray(body.gallery) || body.gallery.length > 200) throw new RouteAccessError(422, "VALIDATION_ERROR", "Portfolio items must be a list of 200 items or fewer.");
      const galleryIds = [...new Set(body.gallery.map((item) => item && typeof item === "object" && typeof (item as JsonRecord).media_asset_id === "string" ? String((item as JsonRecord).media_asset_id).trim() : "").filter(Boolean))];
      if (galleryIds.some((id) => !UUID.test(id))) throw new RouteAccessError(422, "INVALID_MEDIA_REFERENCE", "A portfolio image reference is invalid.");
      const { data: galleryAssets, error: galleryAssetError } = galleryIds.length
        ? await db.from("media_assets").select("id, secure_url, resource_type").eq("workspace_id", access.workspaceId).eq("purpose", "gallery").in("lifecycle_state", ["finalized", "published"]).in("id", galleryIds)
        : { data: [], error: null };
      if (galleryAssetError || (galleryAssets || []).length !== galleryIds.length) throw new RouteAccessError(422, "INVALID_MEDIA_REFERENCE", "A portfolio image must be a finalized upload from this workspace.");
      normalizedGallery = normalizeGallery(body.gallery, new Map((galleryAssets || []).map((asset: { id: string; secure_url: string; resource_type: string }) => [asset.id, asset])));
    }
    const providedCollaborations = has(body, "collaborations") ? normalizeCollaborations(body.collaborations) : null;
    let normalizedPosts: JsonRecord[] | null = null;
    if (has(body, "blogPosts")) {
      if (!access.entitlements.canUseBlogPublishing) throw new RouteAccessError(402, "MODULE_LOCKED", "Blog publishing is not included in your current plan.");
      normalizedPosts = normalizeBlogPosts(body.blogPosts);
    }

    const limits = [
      ["links", providedLinks, access.entitlements.bioMaxLinks],
      ["portfolio items", normalizedGallery, access.entitlements.bioMaxGalleryItems],
      ["stories", normalizedPosts?.filter((post) => post.status !== "archived") ?? null, access.entitlements.bioMaxBlogPosts],
    ] as const;
    for (const [label, items] of [
      ["links", providedLinks],
      ["portfolio items", normalizedGallery],
      ["collaborations", providedCollaborations],
      ["stories", normalizedPosts],
    ] as const) {
      const seenIds = new Set<string>();
      for (const item of items || []) {
        if (typeof item.id !== "string") continue;
        if (seenIds.has(item.id)) throw new RouteAccessError(422, "DUPLICATE_CONTENT_REFERENCE", "Each " + label + " entry must appear only once.");
        seenIds.add(item.id);
      }
    }
    for (const [label, items, limit] of limits) {
      if (items && limit !== null && items.length > limit) {
        throw new RouteAccessError(402, "QUOTA_EXCEEDED", "Your current plan allows up to " + limit + " " + label + ".");
      }
    }

    const { data: result, error: saveError } = await db.rpc("save_bio_studio", {
      p_workspace_id: access.workspaceId,
      p_actor_id: access.userId,
      p_expected_draft_version: expectedDraftVersion,
      p_profile: profileFields,
      p_links: providedLinks,
      p_gallery: normalizedGallery,
      p_collaborations: providedCollaborations,
      p_blog_posts: normalizedPosts,
      p_publish: body.publish !== false,
    });
    if (saveError || !result) {
      console.error("Bio studio persistence failed", saveError?.message || "No result returned");
      throw new RouteAccessError(503, "SAVE_FAILED", "Your changes could not be saved. Please retry.");
    }
    if (result.ok === false) throw new RouteAccessError(409, String(result.code || "SAVE_CONFLICT"), String(result.message || "Your website changed in another session. Reload before saving."));

    const [savedLinks, savedGallery, savedCollaborations, savedPosts] = await Promise.all([
      providedLinks !== null
        ? db.from("bio_links").select("id, position").eq("workspace_id", access.workspaceId).eq("bio_profile_id", profile.id).order("position", { ascending: true })
        : Promise.resolve({ data: null, error: null }),
      normalizedGallery !== null
        ? db.from("bio_gallery_items").select("id, position").eq("workspace_id", access.workspaceId).eq("bio_profile_id", profile.id).order("position", { ascending: true })
        : Promise.resolve({ data: null, error: null }),
      providedCollaborations !== null
        ? db.from("bio_collaborations").select("id, position").eq("workspace_id", access.workspaceId).eq("bio_profile_id", profile.id).order("position", { ascending: true })
        : Promise.resolve({ data: null, error: null }),
      normalizedPosts !== null
        ? db.from("bio_blog_posts").select("id, slug").eq("workspace_id", access.workspaceId).eq("bio_profile_id", profile.id).order("slug", { ascending: true })
        : Promise.resolve({ data: null, error: null }),
    ]);
    const savedIds: JsonRecord = {};
    if (providedLinks !== null) savedIds.links = (savedLinks.data || []).map((item: { id: string; position: number }) => ({ id: item.id, position: item.position }));
    if (normalizedGallery !== null) savedIds.gallery = (savedGallery.data || []).map((item: { id: string; position: number }) => ({ id: item.id, position: item.position }));
    if (providedCollaborations !== null) savedIds.collaborations = (savedCollaborations.data || []).map((item: { id: string; position: number }) => ({ id: item.id, position: item.position }));
    if (normalizedPosts !== null) savedIds.blogPosts = (savedPosts.data || []).map((item: { id: string; slug: string }) => ({ id: item.id, slug: String(item.slug) }));
    if ([savedLinks, savedGallery, savedCollaborations, savedPosts].some((query) => query.error)) {
      console.error("Bio studio saved, but stable references could not be refreshed.");
      throw new RouteAccessError(503, "SAVE_RELOAD_REQUIRED", "Your changes were saved. Reload the website editor to continue safely.");
    }

    return NextResponse.json({
      ok: true,
      saved: true,
      draft_version: result.draft_version,
      savedIds,
      published: result.published?.ok ? result.published : null,
      publishError: result.published?.ok === false ? result.published : null,
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return handleRouteError(error);
  }
}
