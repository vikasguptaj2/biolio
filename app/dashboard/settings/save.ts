"use server";

import { revalidatePath } from "next/cache";
import { requireWorkspaceAccess, RouteAccessError } from "@/lib/server/http/guard";
import { createClient } from "@/lib/supabase/server";

export async function saveWorkspaceSettings(
  inputName: string,
  inputRole: string,
  workspaceId?: string
) {
  const name = typeof inputName === "string" ? inputName.trim() : "";
  const role = typeof inputRole === "string" ? inputRole.trim() : "";
  if (!name || name.length > 80 || !role || role.length > 100) {
    return { ok: false, message: "Enter a workspace name (up to 80 chars) and creator role (up to 100 chars)." };
  }
  try {
    const access = await requireWorkspaceAccess({
      minRole: "owner",
      module: "none",
      workspaceId,
    });
    const db = await createClient();
    const { data, error } = await db
      .from("workspaces")
      .update({ name, creator_role: role })
      .eq("id", access.workspaceId)
      .eq("owner_id", access.userId)
      .select("id")
      .maybeSingle();
    if (error || !data) {
      return { ok: false, message: "Workspace settings could not be saved. Please try again." };
    }
    revalidatePath("/dashboard", "layout");
    return { ok: true, message: "Workspace settings saved." };
  } catch (error) {
    return {
      ok: false,
      message: error instanceof RouteAccessError ? error.message : "Workspace settings are temporarily unavailable.",
    };
  }
}
