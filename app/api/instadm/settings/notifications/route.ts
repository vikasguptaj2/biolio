import { NextRequest, NextResponse } from "next/server";
import { parseLocaleFromCookieHeader } from "@/lib/instadm/i18n/core";
import { readBoundedJson } from "@/lib/server/http/bounded-body";
import { handleRouteError, verifySameOrigin } from "@/lib/server/http/guard";
import { requireInstadmWorkspaceAccess } from "@/lib/server/instadm/access";
import {
  getWorkspaceNotificationPreferences,
  isOperationalMailConfigured,
  updateWorkspaceNotificationPreferences,
} from "@/lib/server/instadm/notifications/service";

const PRIVATE_NO_STORE = { "Cache-Control": "private, no-store" } as const;

export async function GET(request: NextRequest) {
  try {
    const workspaceId =
      request.nextUrl.searchParams.get("workspaceId")?.trim() || undefined;
    const ctx = await requireInstadmWorkspaceAccess({
      workspaceId,
      permission: "workspace.read",
    });

    const cookieLocale =
      parseLocaleFromCookieHeader(request.headers.get("cookie")) ?? "en";
    const preferences = await getWorkspaceNotificationPreferences(
      ctx,
      cookieLocale
    );

    return NextResponse.json(
      {
        ok: true,
        workspaceId: ctx.workspaceId,
        preferences,
        mailConfigured: isOperationalMailConfigured(),
      },
      { headers: PRIVATE_NO_STORE }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function PATCH(request: NextRequest) {
  try {
    verifySameOrigin(request);
    const body = await readBoundedJson(
      request,
      4_096,
      "Notification preferences payload must be a JSON object."
    );
    const workspaceId =
      typeof body.workspaceId === "string" && body.workspaceId.trim()
        ? body.workspaceId.trim()
        : request.nextUrl.searchParams.get("workspaceId")?.trim() || undefined;

    const ctx = await requireInstadmWorkspaceAccess({
      workspaceId,
      permission: "workspace.read",
    });

    const preferences = await updateWorkspaceNotificationPreferences(ctx, body);

    return NextResponse.json(
      {
        ok: true,
        workspaceId: ctx.workspaceId,
        preferences,
        mailConfigured: isOperationalMailConfigured(),
      },
      { headers: PRIVATE_NO_STORE }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
