import { NextResponse, type NextRequest } from "next/server";
import { getServerEnv } from "@/lib/server/config/env";
import { readBoundedJson } from "@/lib/server/http/bounded-body";
import { handleRouteError, verifySameOrigin } from "@/lib/server/http/guard";
import { requireInstadmWorkspaceAccess } from "@/lib/server/instadm/access";
import {
  cloudinaryWorkspaceFolder,
  isInstadmMediaPurpose,
  signCloudinaryParams,
} from "@/lib/server/media/cloudinary";
import { createAdminClient } from "@/lib/supabase/admin";

const MAX_BYTES = 10 * 1024 * 1024;
const NO_STORE = { "Cache-Control": "no-store" } as const;

export async function POST(request: NextRequest) {
  try {
    verifySameOrigin(request);
    const body = await readBoundedJson(request, 4_096, "Invalid request body.");
    const workspaceId =
      typeof body.workspaceId === "string" && body.workspaceId.trim()
        ? body.workspaceId.trim()
        : request.nextUrl.searchParams.get("workspaceId")?.trim() || undefined;
    const ctx = await requireInstadmWorkspaceAccess({
      workspaceId,
      permission: "automations.write",
    });

    const purpose =
      typeof body.purpose === "string"
        ? body.purpose.trim().toLowerCase()
        : "instadm_card";
    const resourceType = body.resourceType === "video" ? "video" : "image";

    if (!isInstadmMediaPurpose(purpose)) {
      return NextResponse.json(
        { error: { code: "VALIDATION_ERROR", message: "Unsupported InstaDM media purpose." } },
        { status: 422, headers: NO_STORE }
      );
    }
    if (resourceType !== "image") {
      return NextResponse.json(
        { error: { code: "VALIDATION_ERROR", message: "InstaDM media signing supports images only." } },
        { status: 422, headers: NO_STORE }
      );
    }

    const env = getServerEnv();
    if (!env.CLOUDINARY_CLOUD_NAME || !env.CLOUDINARY_API_KEY || !env.CLOUDINARY_API_SECRET) {
      return NextResponse.json(
        { error: { code: "PROVIDER_NOT_READY", message: "Cloudinary is not configured on this server." } },
        { status: 503, headers: NO_STORE }
      );
    }

    const allowedFormats = "jpg,jpeg,png,webp,avif";
    const folder = cloudinaryWorkspaceFolder(ctx.workspaceId, purpose);
    const { data: ticket, error } = await createAdminClient().rpc(
      "instadm_reserve_media_upload",
      {
        p_workspace_id: ctx.workspaceId,
        p_actor_id: ctx.userId,
        p_purpose: purpose,
      }
    );

    if (error) {
      return NextResponse.json(
        { error: { code: "UPLOAD_UNAVAILABLE", message: "InstaDM upload reservations are unavailable." } },
        { status: 503, headers: NO_STORE }
      );
    }
    if (!ticket) {
      return NextResponse.json(
        { error: { code: "RATE_LIMITED", message: "Hourly upload limit reached. Try again later." } },
        { status: 429, headers: NO_STORE }
      );
    }

    const publicId = "asset_" + ticket.replaceAll("-", "");
    const timestamp = Math.floor(Date.now() / 1000);
    const signature = signCloudinaryParams(
      {
        allowed_formats: allowedFormats,
        folder,
        overwrite: "false",
        public_id: publicId,
        timestamp,
        type: "authenticated",
      },
      env.CLOUDINARY_API_SECRET
    );

    return NextResponse.json(
      {
        ok: true,
        timestamp,
        signature,
        deliveryType: "authenticated",
        apiKey: env.CLOUDINARY_API_KEY,
        cloudName: env.CLOUDINARY_CLOUD_NAME,
        folder,
        publicId,
        purpose,
        overwrite: false,
        resourceType,
        allowedFormats,
        maxBytes: MAX_BYTES,
      },
      { headers: NO_STORE }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
