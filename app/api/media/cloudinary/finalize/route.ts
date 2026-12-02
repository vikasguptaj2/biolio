import { readBoundedText } from "@/lib/server/http/bounded-body";
import { NextResponse, type NextRequest } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { getServerEnv } from "@/lib/server/config/env";
import {
  handleRouteError,
  requireWorkspaceAccess,
  verifySameOrigin,
} from "@/lib/server/http/guard";

const PURPOSES = new Set(["avatar", "cover", "gallery", "blog_cover", "collab_logo"]);
const IMAGE_FORMATS = new Set(["jpg", "jpeg", "png", "webp", "avif"]);
const MAX_BYTES = 10 * 1024 * 1024;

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

export async function POST(request: NextRequest) {
  try {
    verifySameOrigin(request);
    const access = await requireWorkspaceAccess({ minRole: "editor", module: "bio" });
    const raw = await readBoundedText(request, 8_192);

    let body: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(raw || "{}");
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Invalid body");
      body = parsed as Record<string, unknown>;
    } catch {
      return NextResponse.json({ error: { code: "VALIDATION_ERROR", message: "Invalid request body." } }, { status: 400 });
    }

    const env = getServerEnv();
    if (!env.CLOUDINARY_CLOUD_NAME || !env.CLOUDINARY_API_KEY || !env.CLOUDINARY_API_SECRET) {
      return NextResponse.json({ error: { code: "PROVIDER_NOT_READY", message: "Cloudinary is not configured on this server." } }, { status: 503 });
    }

    const altText = typeof body.altText === "string" ? body.altText.trim() : "";
    if (altText.length > 400) return NextResponse.json({error:{message:"Image description must be 400 characters or fewer."}},{status:422});
    const rawPurpose = typeof body.purpose === "string" ? body.purpose.trim().toLowerCase() : "gallery";
    const purpose = rawPurpose === "blog" ? "blog_cover" : rawPurpose === "collaboration" ? "collab_logo" : rawPurpose;
    const resourceType = body.resourceType === "video" ? "video" : "image";
    const publicId = typeof body.cloudinaryPublicId === "string" ? body.cloudinaryPublicId.trim() : "";
    const assetSuffix = publicId.split("/").filter(Boolean).at(-1) || "";

    if (!PURPOSES.has(purpose) || resourceType !== "image") {
      return NextResponse.json({ error: { code: "VALIDATION_ERROR", message: "Invalid media purpose or resource type." } }, { status: 422 });
    }
    if (!/^asset_[a-f0-9]{32}$/i.test(assetSuffix) || publicId.includes("..")) {
      return NextResponse.json({ error: { code: "VALIDATION_ERROR", message: "Invalid Cloudinary asset reference." } }, { status: 422 });
    }
    const supabase = createAdminClient();
    const hex = assetSuffix.slice(6);
    const id = [hex.slice(0,8), hex.slice(8,12), hex.slice(12,16), hex.slice(16,20), hex.slice(20)].join("-");
    const expectedFolder = `biolio/workspaces/${access.workspaceId}/${purpose}`;
    if (publicId !== expectedFolder + "/" + assetSuffix) return NextResponse.json({ error: { message: "Invalid workspace upload." } }, { status: 422 });
    const columns = "id, alt_text, secure_url, purpose, resource_type, format, bytes, width, height" as const;
    const findSaved = () => supabase.from("media_assets").select(columns).eq("workspace_id", access.workspaceId)
      .eq("uploaded_by", access.userId).eq("cloudinary_public_id", publicId).eq("id", id).in("lifecycle_state", ["finalized", "published"]).maybeSingle();
    const success = (mediaAsset: unknown) => NextResponse.json({ ok: true, mediaAsset }, { headers: { "Cache-Control": "no-store" } });
    const existing = await findSaved();
    if (existing.error) return NextResponse.json({ error: { message: "Media library unavailable." } }, { status: 503 });
    if (existing.data) return success(existing.data);
    const ticket = await supabase.from("media_upload_intents").select("id").eq("id", id)
      .eq("workspace_id", access.workspaceId).eq("actor_id", access.userId).eq("purpose", purpose)
      .gte("created_at", new Date(Date.now() - 86400000).toISOString()).maybeSingle();
    if (ticket.error || !ticket.data) return NextResponse.json({ error: { message: "Could not verify this upload reservation." } }, { status: ticket.error ? 503 : 404 });
    const encodedPublicId = publicId.split("/").map((part) => encodeURIComponent(part)).join("/");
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
        return NextResponse.json({ error: { code: "NOT_FOUND", message: "Cloudinary upload was not found." } }, { status: 404 });
      }
      if (!response.ok) throw new Error("Cloudinary verification failed.");
      resource = await response.json() as CloudinaryResource;
    } catch {
      return NextResponse.json({ error: { code: "PROVIDER_ERROR", message: "Could not verify the Cloudinary upload." } }, { status: 502 });
    }

    const actualFolder = typeof resource.asset_folder === "string" ? resource.asset_folder : "";
    const inExpectedFolder = actualFolder === expectedFolder || actualFolder.startsWith(`${expectedFolder}/`) ||
      (typeof resource.public_id === "string" && resource.public_id.startsWith(`${expectedFolder}/`));
    const format = typeof resource.format === "string" ? resource.format.toLowerCase() : "";
    const allowedFormats = IMAGE_FORMATS;
    const bytes = Number(resource.bytes);
    const secureUrl = typeof resource.secure_url === "string" ? resource.secure_url : "";
    let parsedUrl: URL | null = null;
    try { parsedUrl = new URL(secureUrl); } catch { parsedUrl = null; }

    if (
      resource.resource_type !== resourceType || resource.type !== "authenticated" ||
      !inExpectedFolder || resource.public_id !== publicId ||
      !allowedFormats.has(format) || !Number.isSafeInteger(bytes) || bytes < 1 || bytes > MAX_BYTES ||
      !resource.asset_id || !parsedUrl || parsedUrl.protocol !== "https:" ||
      parsedUrl.hostname !== "res.cloudinary.com" ||
      !parsedUrl.pathname.startsWith(`/${env.CLOUDINARY_CLOUD_NAME}/${resourceType}/authenticated/`)
    ) {
      return NextResponse.json({ error: { code: "VALIDATION_ERROR", message: "Cloudinary asset metadata does not match this workspace upload." } }, { status: 422 });
    }

    const width = Number.isSafeInteger(resource.width) && Number(resource.width) > 0 ? Number(resource.width) : null;
    const height = Number.isSafeInteger(resource.height) && Number(resource.height) > 0 ? Number(resource.height) : null;
    const { data: inserted, error: insertError } = await supabase
      .from("media_assets")
      .insert({
        id,
        workspace_id: access.workspaceId,
        uploaded_by: access.userId,
        alt_text: altText,
        purpose,
        cloudinary_asset_id: resource.asset_id,
        cloudinary_public_id: resource.public_id || publicId,
        resource_type: resourceType,
        delivery_type: "authenticated",
        format,
        bytes,
        width,
        height,
        secure_url: "/api/media/assets/" + id,
        lifecycle_state: "finalized",
      })
      .select(columns)
      .single();

    if (insertError?.code === "23505") {
      const retry = await findSaved();
      if (retry.data) return success(retry.data);
    }
    if (insertError || !inserted) return NextResponse.json({ error: { message: "The verified image could not be saved. Retry the upload verification." } }, { status: 503 });
    return success(inserted);
  } catch (error) {
    return handleRouteError(error);
  }
}
