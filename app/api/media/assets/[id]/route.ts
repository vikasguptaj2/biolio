import { createHash } from "node:crypto";
import { connection } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { getServerEnv } from "@/lib/server/config/env";
import { requireWorkspaceAccess, RouteAccessError } from "@/lib/server/http/guard";
import { liveImageReferences } from "@/lib/server/media/library";

const mime: Record<string,string> = {jpg:"image/jpeg",jpeg:"image/jpeg",png:"image/png",webp:"image/webp",avif:"image/avif"};
const headers = {"Cache-Control":"private, no-store", "X-Content-Type-Options":"nosniff", Vary:"Cookie"};
const failure = (status:number) => new Response(null,{status,headers});

export async function GET(_request: Request, {params}: {params:Promise<{id:string}>}) {
  await connection();
  const {id} = await params;
  if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id)) return failure(404);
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
  // Keep the signed CDN URL on the server so unpublishing also revokes public delivery here.
  const path = cloudinary_public_id + "." + format;
  const signature = createHash("sha1").update(path + secret).digest("base64url").slice(0,8);
  const url = "https://res.cloudinary.com/" + encodeURIComponent(cloud) + "/image/authenticated/s--" + signature + "--/" + path.split("/").map(encodeURIComponent).join("/");
  try {
    const response = await fetch(url,{cache:"no-store",redirect:"error",signal:AbortSignal.timeout(12000)});
    if (!response.ok || !response.body) return failure(502);
    return new Response(response.body,{headers:{...headers,"Content-Type":mime[format]}});
  } catch { return failure(502); }
}
