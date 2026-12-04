import { NextRequest, NextResponse } from "next/server";
import {
  requireWorkspaceAccess,
  handleRouteError,
  verifySameOrigin,
} from "@/lib/server/http/guard";
import { createAdminClient } from "@/lib/supabase/admin";

/**
 * DPDP DATA PORTABILITY EXPORT (`POST /api/account/export`)
 * Reference: SECURITY.md §10, ROUTES_AND_ACCESS.md §4
 *
 * Exports all creator personal data, bio content, blog entries, and automation configurations
 * in portable JSON format.
 */
export async function POST(request: NextRequest) {
  try {
    verifySameOrigin(request);
    const ctx = await requireWorkspaceAccess({ minRole: "owner", module: "none" });

    const db = createAdminClient();

    const [
      profileResult,
      bioProfileResult,
      linksResult,
      galleryResult,
      collaborationsResult,
      blogPostsResult,
      publishedVersionsResult,
      mediaAssetsResult,
      inquiriesResult,
      rulesResult,
      subscriptionsResult,
    ] = await Promise.all([
      db.from("user_profiles").select("*").eq("id", ctx.userId).maybeSingle(),
      db.from("bio_profiles").select("*").eq("workspace_id", ctx.workspaceId).maybeSingle(),
      db.from("bio_links").select("*").eq("workspace_id", ctx.workspaceId),
      db.from("bio_gallery_items").select("*").eq("workspace_id", ctx.workspaceId),
      db.from("bio_collaborations").select("*").eq("workspace_id", ctx.workspaceId),
      db.from("bio_blog_posts").select("*").eq("workspace_id", ctx.workspaceId),
      db
        .from("bio_published_versions")
        .select("id, version_number, handle_at_publish, published_at, created_at")
        .eq("workspace_id", ctx.workspaceId),
      db
        .from("media_assets")
        .select("id, purpose, resource_type, delivery_type, format, bytes, width, height, alt_text, lifecycle_state, created_at")
        .eq("workspace_id", ctx.workspaceId),
      db.from("bio_contact_submissions").select("*").eq("workspace_id", ctx.workspaceId),
      db.from("automation_rules").select("*").eq("workspace_id", ctx.workspaceId),
      db.from("subscriptions").select("*").eq("workspace_id", ctx.workspaceId),
    ]);

    if (
      [
        profileResult,
        bioProfileResult,
        linksResult,
        galleryResult,
        collaborationsResult,
        blogPostsResult,
        publishedVersionsResult,
        mediaAssetsResult,
        inquiriesResult,
        rulesResult,
        subscriptionsResult,
      ].some((result) => result.error)
    ) {
      throw new Error("Could not generate DPDP data export.");
    }

    const profile = profileResult.data;
    const bioProfile = bioProfileResult.data;
    const links = linksResult.data;
    const gallery = galleryResult.data;
    const collaborations = collaborationsResult.data;
    const blogPosts = blogPostsResult.data;
    const publishedVersions = publishedVersionsResult.data;
    const mediaAssets = mediaAssetsResult.data;
    const inquiries = inquiriesResult.data;
    const rules = rulesResult.data;
    const subscriptions = subscriptionsResult.data;

    const exportBundle = {
      export_version: "1.1",
      generated_at: new Date().toISOString(),
      creator: {
        id: profile?.id,
        email: profile?.email,
        full_name: profile?.full_name,
        created_at: profile?.created_at,
      },
      workspace: {
        id: ctx.workspaceId,
        slug: ctx.workspaceSlug,
        name: ctx.workspaceName,
      },
      bio_studio: {
        profile: bioProfile,
        links: links || [],
        gallery: gallery || [],
        collaborations: collaborations || [],
        blog_posts: blogPosts || [],
        published_versions: publishedVersions || [],
        media_assets: mediaAssets || [],
        inquiries: inquiries || [],
      },
      automation: {
        rules: rules || [],
      },
      billing: {
        subscriptions: subscriptions || [],
      },
    };

    return new NextResponse(JSON.stringify(exportBundle, null, 2), {
      status: 200,
      headers: {
        "Content-Type": "application/json",
        "Content-Disposition": `attachment; filename="biolio-data-export-${ctx.workspaceSlug}-${Date.now()}.json"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    return handleRouteError(error);
  }
}

