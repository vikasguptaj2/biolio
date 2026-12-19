import { NextResponse, type NextRequest } from "next/server";
import { getServerEnv } from "@/lib/server/config/env";
import { readBoundedJson } from "@/lib/server/http/bounded-body";
import { handleRouteError, verifySameOrigin } from "@/lib/server/http/guard";
import { requireInstadmWorkspaceAccess } from "@/lib/server/instadm/access";
import {
  cloudinaryWorkspaceFolder,
  isInstadmMediaPurpose,
} from "@/lib/server/media/cloudinary";
import { createAdminClient } from "@/lib/supabase/admin";

const IMAGE_FORMATS = new Set(["jpg", "jpeg", "png", "webp", "avif"]);
const MAX_BYTES = 10 * 1024 * 1024;
const NO_STORE = { "Cache-Control": "no-store" } as const;

interface CloudinaryResource {
  asset_id?: string;
  asset_folder?: string;
  public_id?: string;
  resource_type?: string;
  type?: string;
  format?: string;
  bytes?: number;
  width?: number;
  height?: number;
  secure_url?: string;
}

function errorResponse(code: string, message: string, status: number) {
  return NextResponse.json({ error: { code, message } }, { status, headers: NO_STORE });
}

export async function POST(request: NextRequest) {
  try {
    verifySameOrigin(request);
    const body = await readBoundedJson(request, 8_192, "Invalid request body.");
    const workspaceId =
      typeof body.workspaceId === "string" && body.workspaceId.trim()
        ? body.workspaceId.trim()
        : request.nextUrl.searchParams.get("workspaceId")?.trim() || undefined;
    const ctx = await requireInstadmWorkspaceAccess({
      workspaceId,
      permission: "automations.write",
    });

    const env = getServerEnv();
    if (!env.CLOUDINARY_CLOUD_NAME || !env.CLOUDINARY_API_KEY || !env.CLOUDINARY_API_SECRET) {
      return errorResponse("PROVIDER_NOT_READY", "Cloudinary is not configured on this server.", 503);
    }

    const altText = typeof body.altText === "string" ? body.altText.trim() : "";
    if (altText.length > 400) {
      return errorResponse("VALIDATION_ERROR", "Image description must be 400 characters or fewer.", 422);
    }
    const purpose =
      typeof body.purpose === "string"
        ? body.purpose.trim().toLowerCase()
        : "instadm_card";
    const resourceType = body.resourceType === "video" ? "video" : "image";
    const publicId =
      typeof body.cloudinaryPublicId === "string" ? body.cloudinaryPublicId.trim() : "";
    const assetSuffix = publicId.split("/").filter(Boolean).at(-1) || "";

    if (!isInstadmMediaPurpose(purpose) || resourceType !== "image") {
      return errorResponse("VALIDATION_ERROR", "Invalid InstaDM media purpose or resource type.", 422);
    }
    if (!/^asset_[a-f0-9]{32}$/i.test(assetSuffix) || publicId.includes("..")) {
      return errorResponse("VALIDATION_ERROR", "Invalid Cloudinary asset reference.", 422);
    }

    const hex = assetSuffix.slice(6);
    const id = [
      hex.slice(0, 8),
      hex.slice(8, 12),
      hex.slice(12, 16),
      hex.slice(16, 20),
      hex.slice(20),
    ].join("-");
    const expectedFolder = cloudinaryWorkspaceFolder(ctx.workspaceId, purpose);
    if (publicId !== `${expectedFolder}/${assetSuffix}`) {
      return errorResponse("VALIDATION_ERROR", "Invalid isolated InstaDM workspace upload path.", 422);
    }

    const supabase = createAdminClient();
    const ticket = await supabase
      .from("instadm_media_upload_intents")
      .select("id, cleanup_claimed_at")
      .eq("id", id)
      .eq("workspace_id", ctx.workspaceId)
      .eq("actor_id", ctx.userId)
      .eq("purpose", purpose)
      .gte("created_at", new Date(Date.now() - 86_400_000).toISOString())
      .maybeSingle();

    if (ticket.error) {
      return errorResponse("MEDIA_UNAVAILABLE", "InstaDM upload reservations unavailable.", 503);
    }

    const existing = await supabase
      .from("media_assets")
      .select("id, alt_text, secure_url, purpose, resource_type, format, bytes, width, height, lifecycle_state, cloudinary_public_id, uploaded_by")
      .eq("workspace_id", ctx.workspaceId)
      .eq("id", id)
      .maybeSingle();

    if (existing.error) {
      return errorResponse("MEDIA_UNAVAILABLE", "Media storage unavailable.", 503);
    }
    if (existing.data) {
      if (
        existing.data.lifecycle_state === "pending_delete" ||
        existing.data.lifecycle_state === "deleted"
      ) {
        return errorResponse("ASSET_RETIRED", "This image asset has already been removed.", 409);
      }
      if (
        existing.data.uploaded_by === ctx.userId &&
        existing.data.cloudinary_public_id === publicId &&
        ["finalized", "published"].includes(existing.data.lifecycle_state)
      ) {
        return NextResponse.json(
          {
            ok: true,
            mediaAsset: {
              id: existing.data.id,
              alt_text: existing.data.alt_text,
              secure_url: existing.data.secure_url,
              purpose: existing.data.purpose,
              resource_type: existing.data.resource_type,
              format: existing.data.format,
              bytes: existing.data.bytes,
              width: existing.data.width,
              height: existing.data.height,
            },
          },
          { headers: NO_STORE }
        );
      }
      return errorResponse("VALIDATION_ERROR", "Cloudinary asset conflict detected.", 409);
    }

    if (!ticket.data) {
      return errorResponse("RESERVATION_NOT_FOUND", "Could not verify InstaDM upload reservation.", 404);
    }
    if (ticket.data.cleanup_claimed_at) {
      return errorResponse("ASSET_RETIRED", "Upload reservation expired during cleanup.", 409);
    }

    const encodedPublicId = publicId
      .split("/")
      .map((part) => encodeURIComponent(part))
      .join("/");
    const metadataUrl = `https://api.cloudinary.com/v1_1/${encodeURIComponent(env.CLOUDINARY_CLOUD_NAME)}/resources/${resourceType}/authenticated/${encodedPublicId}`;

    let resource: CloudinaryResource;
    try {
      const response = await fetch(metadataUrl, {
        headers: {
          Authorization: `Basic ${Buffer.from(`${env.CLOUDINARY_API_KEY}:${env.CLOUDINARY_API_SECRET}`).toString("base64")}`,
          Accept: "application/json",
        },
        cache: "no-store",
        signal: AbortSignal.timeout(8_000),
      });
      if (response.status === 404) {
        return errorResponse("NOT_FOUND", "Cloudinary upload was not found.", 404);
      }
      if (!response.ok) {
        throw new Error("Cloudinary verification failed.");
      }
      resource = (await response.json()) as CloudinaryResource;
    } catch {
      return errorResponse("PROVIDER_ERROR", "Could not verify the Cloudinary upload.", 502);
    }

    const actualFolder =
      typeof resource.asset_folder === "string" ? resource.asset_folder : "";
    const inExpectedFolder =
      actualFolder === expectedFolder ||
      actualFolder.startsWith(`${expectedFolder}/`) ||
      (typeof resource.public_id === "string" &&
        resource.public_id.startsWith(`${expectedFolder}/`));
    const format =
      typeof resource.format === "string" ? resource.format.toLowerCase() : "";
    const bytes = Number(resource.bytes);
    const secureUrl =
      typeof resource.secure_url === "string" ? resource.secure_url : "";
    let parsedUrl: URL | null = null;
    try {
      parsedUrl = new URL(secureUrl);
    } catch {
      parsedUrl = null;
    }

    if (
      resource.resource_type !== resourceType ||
      resource.type !== "authenticated" ||
      !inExpectedFolder ||
      resource.public_id !== publicId ||
      !IMAGE_FORMATS.has(format) ||
      !Number.isSafeInteger(bytes) ||
      bytes < 1 ||
      bytes > MAX_BYTES ||
      !resource.asset_id ||
      !parsedUrl ||
      parsedUrl.protocol !== "https:" ||
      parsedUrl.hostname !== "res.cloudinary.com" ||
      !parsedUrl.pathname.startsWith(
        `/${env.CLOUDINARY_CLOUD_NAME}/${resourceType}/authenticated/`
      )
    ) {
      return errorResponse(
        "VALIDATION_ERROR",
        "Cloudinary asset metadata does not match isolated InstaDM workspace upload.",
        422
      );
    }

    const width =
      Number.isSafeInteger(resource.width) && Number(resource.width) > 0
        ? Number(resource.width)
        : 0;
    const height =
      Number.isSafeInteger(resource.height) && Number(resource.height) > 0
        ? Number(resource.height)
        : 0;

    const { data: finalizedRaw, error: finalizeRpcError } = await supabase.rpc(
      "instadm_finalize_media_upload",
      {
        p_id: id,
        p_workspace_id: ctx.workspaceId,
        p_actor_id: ctx.userId,
        p_purpose: purpose,
        p_alt_text: altText,
        p_cloudinary_asset_id: resource.asset_id,
        p_cloudinary_public_id: resource.public_id || publicId,
        p_format: format,
        p_bytes: bytes,
        p_width: width > 0 ? width : (null as unknown as number),
        p_height: height > 0 ? height : (null as unknown as number),
        p_secure_url: secureUrl,
      }
    );

    if (
      finalizeRpcError ||
      !finalizedRaw ||
      typeof finalizedRaw !== "object" ||
      Array.isArray(finalizedRaw)
    ) {
      return errorResponse("SAVE_FAILED", "Could not finalize InstaDM media upload.", 503);
    }

    const finalized = finalizedRaw as Record<string, unknown>;
    if (finalized.ok !== true) {
      return errorResponse(
        typeof finalized.code === "string" ? finalized.code : "SAVE_FAILED",
        typeof finalized.message === "string"
          ? finalized.message
          : "Could not finalize InstaDM upload.",
        typeof finalized.status === "number" ? finalized.status : 409
      );
    }

    return NextResponse.json(
      { ok: true, mediaAsset: finalized.mediaAsset },
      { headers: NO_STORE }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
