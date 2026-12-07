import { readBoundedJson } from "@/lib/server/http/bounded-body";
import { createAdminClient } from "@/lib/supabase/admin";
import { NextResponse, type NextRequest } from "next/server";
import { getServerEnv } from "@/lib/server/config/env";
import { resolveCloudinaryFolderPrefix, signCloudinaryParams } from "@/lib/server/media/cloudinary";
import {
  handleRouteError,
  requireWorkspaceAccess,
  verifySameOrigin,
} from "@/lib/server/http/guard";

const ALLOWED_PURPOSES = new Set(["avatar", "cover", "gallery", "blog_cover", "collab_logo"]);
const MAX_BYTES = 10 * 1024 * 1024;
const NO_STORE = { "Cache-Control": "no-store" } as const;

export async function POST(request: NextRequest) {
  try {
    verifySameOrigin(request);
    const access = await requireWorkspaceAccess({ minRole: "editor", module: "bio" });
    const body = await readBoundedJson(request, 4_096, "Invalid request body.");

    const purposeInput = typeof body.purpose === "string" ? body.purpose.trim().toLowerCase() : "gallery";
    const purpose = purposeInput === "blog" ? "blog_cover" : purposeInput === "collaboration" ? "collab_logo" : purposeInput;
    const resourceType = body.resourceType === "video" ? "video" : "image";
    if (!ALLOWED_PURPOSES.has(purpose)) {
      return NextResponse.json({ error: { code: "VALIDATION_ERROR", message: "Unsupported media purpose." } }, { status: 422, headers: NO_STORE });
    }
    if (resourceType !== "image") {
      return NextResponse.json({ error: { code: "VIDEO_LINK_REQUIRED", message: "Upload images to your portfolio. Add a public video link for video work." } }, { status: 422, headers: NO_STORE });
    }

    const env = getServerEnv();
    if (!env.CLOUDINARY_CLOUD_NAME || !env.CLOUDINARY_API_KEY || !env.CLOUDINARY_API_SECRET) {
      return NextResponse.json({ error: { code: "PROVIDER_NOT_READY", message: "Cloudinary is not configured on this server." } }, { status: 503, headers: NO_STORE });
    }

    const allowedFormats = "jpg,jpeg,png,webp,avif";
    const folderPrefix = resolveCloudinaryFolderPrefix();
    const folder = folderPrefix === "biolio/workspaces"
      ? `biolio/workspaces/${access.workspaceId}/${purpose}`
      : `${folderPrefix}/${access.workspaceId}/${purpose}`;
    const { data: ticket, error } = await createAdminClient().rpc("reserve_media_upload", {
      p_workspace: access.workspaceId, p_actor: access.userId, p_purpose: purpose,
    });
    if (error) return NextResponse.json({ error: { code: "UPLOAD_UNAVAILABLE", message: "Upload reservations are unavailable." } }, { status: 503, headers: NO_STORE });
    if (!ticket) return NextResponse.json({ error: { code: "RATE_LIMITED", message: "Hourly upload limit reached. Try again later." } }, { status: 429, headers: NO_STORE });
    const publicId = "asset_" + ticket.replaceAll("-", "");
    const timestamp = Math.floor(Date.now() / 1000);
    // Cloudinary signature parameters (alphabetical): allowed_formats=...&folder=...&overwrite=false&public_id=...&timestamp=...&type=authenticated
    const signature = signCloudinaryParams(
      {
        allowed_formats: allowedFormats,
        folder,
        overwrite: "false",
        public_id: publicId,
        timestamp,
        type: "authenticated",
      },
      env.CLOUDINARY_API_SECRET,
    );

    return NextResponse.json({
      ok: true,
      timestamp,
      signature,
      deliveryType: "authenticated",
      apiKey: env.CLOUDINARY_API_KEY,
      cloudName: env.CLOUDINARY_CLOUD_NAME,
      folder,
      publicId,
      overwrite: false,
      resourceType,
      allowedFormats,
      maxBytes: MAX_BYTES,
    }, { headers: NO_STORE });
  } catch (error) {
    return handleRouteError(error);
  }
}
