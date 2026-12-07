import { connection, NextResponse, type NextRequest } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { getServerEnv } from "@/lib/server/config/env";
import { handleRouteError, requireWorkspaceAccess, RouteAccessError, verifySameOrigin } from "@/lib/server/http/guard";
import { buildCloudinaryAuthenticatedDeliveryUrl } from "@/lib/server/media/cloudinary";
import { liveImageReferences, retireMediaAssetForWorkspace } from "@/lib/server/media/library";

const UUID_REGEX = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const mime: Record<string,string> = {jpg:"image/jpeg",jpeg:"image/jpeg",png:"image/png",webp:"image/webp",avif:"image/avif"};
const headers = {"Cache-Control":"private, no-store", "X-Content-Type-Options":"nosniff", Vary:"Cookie"};
const failure = (status:number) => new Response(null,{status,headers});

export async function GET(_request: Request, {params}: {params:Promise<{id:string}>}) {
  await connection();
  const {id} = await params;
  if (!UUID_REGEX.test(id)) return failure(404);
  const db = createAdminClient();
  const asset = await db.from("media_assets").select("id,workspace_id,format,cloudinary_public_id")
    .eq("id",id).eq("delivery_type","authenticated").eq("resource_type","image").in("lifecycle_state",["finalized","published"]).maybeSingle();
  if (asset.error) return failure(503);
  if (!asset.data || !Object.hasOwn(mime,asset.data.format)) return failure(404);
  const {workspace_id,format,cloudinary_public_id} = asset.data;
  const profile = await db.from("bio_profiles").select("handle,is_published,moderation_state").eq("workspace_id",workspace_id).maybeSingle();
  if (profile.error) return failure(503);
  try {
    const live = profile.data?.is_published && profile.data.moderation_state === "normal" && (await liveImageReferences(db,profile.data.handle,workspace_id)).has(asset.data.id);
    if (!live) {
      const access = await requireWorkspaceAccess({minRole:"editor",module:"bio"});
      if (access.workspaceId !== workspace_id) return failure(404);
    }
  } catch (error) {
    return failure(error instanceof RouteAccessError && error.status < 500 ? 404 : 503);
  }
  const {CLOUDINARY_CLOUD_NAME:cloud,CLOUDINARY_API_SECRET:secret} = getServerEnv();
  if (!cloud || !secret) return failure(503);
  // Keep the signed CDN URL on the server so unpublishing or deletion revokes public delivery here.
  const url = buildCloudinaryAuthenticatedDeliveryUrl(cloud, secret, cloudinary_public_id, format);
  try {
    const response = await fetch(url,{cache:"no-store",redirect:"error",signal:AbortSignal.timeout(12000)});
    if (!response.ok || !response.body) return failure(502);
    return new Response(response.body,{headers:{...headers,"Content-Type":mime[format]}});
  } catch { return failure(502); }
}

export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    verifySameOrigin(request);
    const access = await requireWorkspaceAccess({ minRole: "editor", module: "bio" });
    const { id } = await params;
    if (!UUID_REGEX.test(id)) {
      return NextResponse.json(
        { error: { code: "INVALID_MEDIA_ID", message: "Invalid image identifier." } },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }

    const result = await retireMediaAssetForWorkspace(access.workspaceId, id);
    if (result.outcome === "not_found") {
      return NextResponse.json(
        { error: { code: "NOT_FOUND", message: "Image not found in this workspace." } },
        { status: 404, headers: { "Cache-Control": "no-store" } },
      );
    }
    if (result.outcome === "in_use") {
      return NextResponse.json(
        { error: { code: "ASSET_IN_USE", message: result.message, scope: result.scope } },
        { status: 409, headers: { "Cache-Control": "no-store" } },
      );
    }
    if (result.outcome === "conflict") {
      return NextResponse.json(
        { error: { code: "MEDIA_CONFLICT", message: result.message } },
        { status: 409, headers: { "Cache-Control": "no-store" } },
      );
    }

    if (result.outcome === "pending_delete") {
      return NextResponse.json(
        {
          ok: true,
          removedFromLibrary: true,
          deleted: false,
          status: "pending_delete",
          alreadyDeleted: false,
          providerDeleted: false,
          retryScheduled: true,
          message: "Removed from your active media library. Cloud storage deletion is pending and will retry automatically.",
        },
        { status: 202, headers: { "Cache-Control": "no-store" } },
      );
    }

    return NextResponse.json(
      {
        ok: true,
        removedFromLibrary: true,
        deleted: true,
        status: "deleted",
        alreadyDeleted: result.alreadyDeleted,
        providerDeleted: true,
        message: result.alreadyDeleted
          ? "Image was already permanently deleted from your library and storage."
          : "Image permanently deleted from your library and storage.",
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
