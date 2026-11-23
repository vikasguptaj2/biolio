import { NextRequest, NextResponse } from "next/server";
import { requireAdminPermission } from "@/lib/admin-auth";
import { adminErrorResponse, readAdminJson } from "@/lib/server/admin/http";
import { createAdminClient } from "@/lib/supabase/admin";
import { verifySameOrigin } from "@/lib/server/http/guard";

const editableSettings = new Set([
  "new_workspace_signups_enabled",
  "public_bio_publishing_enabled",
]);

interface SettingsRow { key: string; value: unknown; version: number; updated_at: string }

export async function GET() {
  try {
    await requireAdminPermission("settings.manage", { stepUp: false });
    const query = createAdminClient().from("platform_settings" as never) as unknown as {
      select: (columns: string) => {
        in: (column: string, values: string[]) => Promise<{ data: SettingsRow[] | null; error: unknown }>;
      };
    };
    const { data, error } = await query.select("key,value,version,updated_at").in("key", [...editableSettings]);
    if (error) throw new Error("Platform settings could not be loaded.");
    return NextResponse.json({ settings: data || [] }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return adminErrorResponse(error);
  }
}

export async function PATCH(request: NextRequest) {
  try {
    verifySameOrigin(request);
    const actor = await requireAdminPermission("settings.manage");
    const body = await readAdminJson(request, 8_192);
    const key = typeof body.key === "string" ? body.key : "";
    const value = body.value;
    const reason = typeof body.reason === "string" ? body.reason.trim() : "";
    if (!editableSettings.has(key) || !value || typeof value !== "object" || Array.isArray(value) || reason.length < 5 || reason.length > 500) {
      return NextResponse.json({ error: { code: "VALIDATION_ERROR", message: "Choose an editable setting and include a reason of at least five characters." } }, { status: 422, headers: { "Cache-Control": "no-store" } });
    }
    const settingValue = value as Record<string, unknown>;
    if (typeof settingValue.enabled !== "boolean" || Object.keys(settingValue).some((field) => field !== "enabled")) {
      return NextResponse.json({ error: { code: "VALIDATION_ERROR", message: "This setting accepts only an enabled state." } }, { status: 422, headers: { "Cache-Control": "no-store" } });
    }

    const rpc = createAdminClient().rpc as unknown as (name: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: { code?: string; message?: string } | null }>;
    const { data, error } = await rpc("admin_set_platform_setting", {
      p_actor_user_id: actor.userId,
      p_actor_role_id: actor.roleId,
      p_key: key,
      p_value: settingValue,
      p_reason: reason,
    });
    if (error) {
      const status = error.code === "42501" ? 403 : error.code === "22023" ? 422 : 500;
      return NextResponse.json({ error: { code: "SETTING_UPDATE_REJECTED", message: error.message || "Setting update was rejected." } }, { status, headers: { "Cache-Control": "no-store" } });
    }
    return NextResponse.json({ result: data }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return adminErrorResponse(error);
  }
}
