import type { NextRequest } from "next/server";
import { getMediaLibrary } from "@/lib/server/media/library";
import { requireWorkspaceAccess, handleRouteError } from "@/lib/server/http/guard";

export async function GET(request: NextRequest) {
  try {
    const { workspaceId } = await requireWorkspaceAccess({minRole:"editor",module:"bio"});
    const assetId = request.nextUrl.searchParams.get("id") || undefined;
    if (assetId && !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(assetId)) {
      return Response.json({error:{code:"VALIDATION_ERROR",message:"Invalid image."}},{status:400,headers:{"Cache-Control":"private, no-store"}});
    }
    const offset = Number(request.nextUrl.searchParams.get("offset") || 0);
    if (!Number.isSafeInteger(offset) || offset < 0) {
      return Response.json({error:{code:"VALIDATION_ERROR",message:"Invalid page."}},{status:400,headers:{"Cache-Control":"private, no-store"}});
    }
    return Response.json({assets:await getMediaLibrary(workspaceId,offset,assetId)}, {headers:{"Cache-Control":"private, no-store"}});
  } catch (error) { return handleRouteError(error); }
}
