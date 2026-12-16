import "server-only";
import { sha256Hex } from "@/lib/admin-auth";
import type { WorkspaceMemberRole } from "@/lib/creator-auth-state";
import {
  getInstadmRoleDisplayName,
  normalizeInstadmRoleInput,
} from "@/lib/instadm/rbac";
import { RouteAccessError } from "@/lib/server/http/guard";
import {
  resolveInstadmAccessSnapshot,
  requireInstadmWorkspaceAccess,
  throwInstadmRpcError,
  type InstadmWorkspaceSummary,
} from "@/lib/server/instadm/access";
import { createAdminClient } from "@/lib/supabase/admin";

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface InstadmMemberItem {
  userId: string;
  email: string;
  fullName: string | null;
  role: WorkspaceMemberRole;
  displayRole: "Owner" | "Admin" | "Member";
  joinedAt: string;
  isPrimaryOwner: boolean;
}

export async function listUserInstadmWorkspaces(): Promise<{
  workspaces: InstadmWorkspaceSummary[];
  activeWorkspaceId: string | null;
  invalidWorkspaceSelection: boolean;
  workspaceSelectionRequired: boolean;
}> {
  const snapshot = await resolveInstadmAccessSnapshot();
  if (!snapshot.emailConfirmed) {
    throw new RouteAccessError(403, "EMAIL_UNVERIFIED", "Confirm your email address first.");
  }
  if (snapshot.accountStatus !== "active") {
    throw new RouteAccessError(403, "ACCOUNT_SUSPENDED", "Your creator account is not active.");
  }
  if (snapshot.mfaRequired) {
    throw new RouteAccessError(403, "MFA_REQUIRED", "Complete authenticator verification first.");
  }
  return {
    workspaces: snapshot.workspaces,
    activeWorkspaceId: snapshot.activeWorkspace?.id ?? null,
    invalidWorkspaceSelection: snapshot.invalidWorkspaceSelection,
    workspaceSelectionRequired: snapshot.workspaceSelectionRequired,
  };
}

export async function createInstadmWorkspace(params: {
  userId: string;
  ip: string;
  name: string;
  creatorRole?: string;
}) {
  const cleanName = params.name.trim();
  if (cleanName.length < 1 || cleanName.length > 80) {
    throw new RouteAccessError(
      422,
      "VALIDATION_ERROR",
      "Workspace name must be between 1 and 80 characters."
    );
  }

  const adminDb = createAdminClient();
  const limitRes = await adminDb.rpc("consume_rate_limit", {
    p_bucket_key: `instadm_ws_create:${params.userId}:${sha256Hex(params.ip)}`,
    p_window_seconds: 3600,
    p_max_hits: 15,
  });
  if (limitRes.error) {
    throw new RouteAccessError(
      503,
      "AUTHORIZATION_UNAVAILABLE",
      "Workspace creation rate control is temporarily unavailable."
    );
  }
  if (limitRes.data !== true) {
    throw new RouteAccessError(
      429,
      "RATE_LIMITED",
      "Too many workspace creations in the past hour. Try again later."
    );
  }

  const { data, error } = await adminDb.rpc("instadm_create_workspace", {
    p_user_id: params.userId,
    p_name: cleanName,
    p_creator_role: (params.creatorRole || "Creator / Influencer").trim().slice(0, 100),
  });
  if (error) {
    throw new RouteAccessError(500, "WORKSPACE_CREATE_FAILED", "Could not create workspace.");
  }
  const parsed = data as Record<string, unknown> | null;
  if (!parsed || parsed.ok !== true) {
    throwInstadmRpcError(parsed, "Could not create workspace.");
  }
  return parsed.workspace as Record<string, unknown>;
}

export async function updateInstadmWorkspace(params: {
  workspaceId: string;
  actorUserId: string;
  name: string;
}) {
  if (!UUID_REGEX.test(params.workspaceId)) {
    throw new RouteAccessError(400, "INVALID_WORKSPACE", "Invalid workspace identifier.");
  }
  const cleanName = params.name.trim();
  if (cleanName.length < 1 || cleanName.length > 80) {
    throw new RouteAccessError(
      422,
      "VALIDATION_ERROR",
      "Workspace name must be between 1 and 80 characters."
    );
  }

  await requireInstadmWorkspaceAccess({
    workspaceId: params.workspaceId,
    permission: "workspace.update",
    allowInDisabledMode: true,
  });

  const adminDb = createAdminClient();
  const { data, error } = await adminDb.rpc("instadm_update_workspace", {
    p_workspace_id: params.workspaceId,
    p_actor_user_id: params.actorUserId,
    p_name: cleanName,
  });
  if (error) {
    throw new RouteAccessError(500, "WORKSPACE_UPDATE_FAILED", "Could not update workspace.");
  }
  const parsed = data as Record<string, unknown> | null;
  if (!parsed || parsed.ok !== true) {
    throwInstadmRpcError(parsed, "Could not update workspace.");
  }
  return parsed.workspace as Record<string, unknown>;
}

export async function closeInstadmTeamWorkspace(params: {
  workspaceId: string;
  actorUserId: string;
}) {
  if (!UUID_REGEX.test(params.workspaceId)) {
    throw new RouteAccessError(400, "INVALID_WORKSPACE", "Invalid workspace identifier.");
  }

  await requireInstadmWorkspaceAccess({
    workspaceId: params.workspaceId,
    permission: "workspace.delete",
    allowInDisabledMode: true,
  });

  const adminDb = createAdminClient();
  const { data, error } = await adminDb.rpc("instadm_close_team_workspace", {
    p_workspace_id: params.workspaceId,
    p_actor_user_id: params.actorUserId,
  });
  if (error) {
    throw new RouteAccessError(500, "WORKSPACE_CLOSE_FAILED", "Could not close workspace.");
  }
  const parsed = data as Record<string, unknown> | null;
  if (!parsed || parsed.ok !== true) {
    throwInstadmRpcError(parsed, "Could not close workspace.");
  }
  return parsed;
}

export async function listWorkspaceMembers(
  workspaceId: string
): Promise<InstadmMemberItem[]> {
  if (!UUID_REGEX.test(workspaceId)) {
    throw new RouteAccessError(400, "INVALID_WORKSPACE", "Invalid workspace identifier.");
  }

  await requireInstadmWorkspaceAccess({
    workspaceId,
    permission: "members.read",
    allowInDisabledMode: true,
  });

  const adminDb = createAdminClient();
  const [wsRes, membersRes] = await Promise.all([
    adminDb
      .from("workspaces")
      .select("owner_id")
      .eq("id", workspaceId)
      .maybeSingle(),
    adminDb
      .from("workspace_members")
      .select("user_id, role, status, created_at")
      .eq("workspace_id", workspaceId)
      .eq("status", "active")
      .order("created_at", { ascending: true }),
  ]);

  if (wsRes.error || membersRes.error) {
    throw new RouteAccessError(
      503,
      "MEMBERS_UNAVAILABLE",
      "Workspace team roster could not be loaded."
    );
  }

  const rows = membersRes.data || [];
  const userIds = rows.map((r) => r.user_id);
  const profilesRes = userIds.length
    ? await adminDb
        .from("user_profiles")
        .select("id, email, full_name")
        .in("id", userIds)
    : { data: [], error: null };

  if (profilesRes.error) {
    throw new RouteAccessError(
      503,
      "MEMBERS_UNAVAILABLE",
      "Member profiles could not be loaded."
    );
  }

  const profileMap = new Map(
    (profilesRes.data || []).map((p) => [p.id, p])
  );
  const primaryOwnerId = wsRes.data?.owner_id ?? null;

  return rows.map((row) => {
    const profile = profileMap.get(row.user_id);
    const normalizedRole =
      normalizeInstadmRoleInput(row.role) ?? "editor";
    return {
      userId: row.user_id,
      email: profile?.email || "",
      fullName: profile?.full_name || null,
      role: normalizedRole,
      displayRole: getInstadmRoleDisplayName(normalizedRole),
      joinedAt: row.created_at,
      isPrimaryOwner: row.user_id === primaryOwnerId,
    };
  });
}

export async function changeWorkspaceMemberRole(params: {
  workspaceId: string;
  actorUserId: string;
  targetUserId: string;
  rawRole: unknown;
}) {
  if (
    !UUID_REGEX.test(params.workspaceId) ||
    !UUID_REGEX.test(params.targetUserId)
  ) {
    throw new RouteAccessError(400, "VALIDATION_ERROR", "Invalid workspace or member ID.");
  }

  const newRole = normalizeInstadmRoleInput(params.rawRole);
  if (!newRole) {
    throw new RouteAccessError(
      422,
      "INVALID_ROLE",
      "Role must be Owner, Admin, or Member."
    );
  }

  await requireInstadmWorkspaceAccess({
    workspaceId: params.workspaceId,
    permission: "members.manage_roles",
    allowInDisabledMode: true,
  });

  const adminDb = createAdminClient();
  const { data, error } = await adminDb.rpc("instadm_change_member_role", {
    p_workspace_id: params.workspaceId,
    p_actor_user_id: params.actorUserId,
    p_target_user_id: params.targetUserId,
    p_new_role: newRole,
  });
  if (error) {
    throw new RouteAccessError(500, "MEMBER_UPDATE_FAILED", "Could not update member role.");
  }
  const parsed = data as Record<string, unknown> | null;
  if (!parsed || parsed.ok !== true) {
    throwInstadmRpcError(parsed, "Could not update member role.");
  }
  return parsed;
}

export async function removeOrLeaveWorkspaceMember(params: {
  workspaceId: string;
  actorUserId: string;
  targetUserId: string;
}) {
  if (
    !UUID_REGEX.test(params.workspaceId) ||
    !UUID_REGEX.test(params.targetUserId)
  ) {
    throw new RouteAccessError(400, "VALIDATION_ERROR", "Invalid workspace or member ID.");
  }

  const isSelfLeave = params.actorUserId === params.targetUserId;
  await requireInstadmWorkspaceAccess({
    workspaceId: params.workspaceId,
    permission: isSelfLeave ? "workspace.read" : "members.manage_roles",
    allowInDisabledMode: true,
  });

  const adminDb = createAdminClient();
  const { data, error } = await adminDb.rpc("instadm_remove_workspace_member", {
    p_workspace_id: params.workspaceId,
    p_actor_user_id: params.actorUserId,
    p_target_user_id: params.targetUserId,
  });
  if (error) {
    throw new RouteAccessError(500, "MEMBER_REMOVE_FAILED", "Could not remove member.");
  }
  const parsed = data as Record<string, unknown> | null;
  if (!parsed || parsed.ok !== true) {
    throwInstadmRpcError(parsed, "Could not remove member from workspace.");
  }
  return parsed;
}

export async function transferWorkspaceOwnership(params: {
  workspaceId: string;
  actorUserId: string;
  targetUserId: string;
}) {
  if (
    !UUID_REGEX.test(params.workspaceId) ||
    !UUID_REGEX.test(params.targetUserId)
  ) {
    throw new RouteAccessError(400, "VALIDATION_ERROR", "Invalid workspace or target user ID.");
  }

  await requireInstadmWorkspaceAccess({
    workspaceId: params.workspaceId,
    permission: "workspace.transfer_ownership",
    allowInDisabledMode: true,
  });

  const adminDb = createAdminClient();
  const { data, error } = await adminDb.rpc(
    "instadm_transfer_workspace_ownership",
    {
      p_workspace_id: params.workspaceId,
      p_actor_user_id: params.actorUserId,
      p_target_user_id: params.targetUserId,
    }
  );
  if (error) {
    throw new RouteAccessError(
      500,
      "TRANSFER_FAILED",
      "Workspace ownership transfer failed."
    );
  }
  const parsed = data as Record<string, unknown> | null;
  if (!parsed || parsed.ok !== true) {
    throwInstadmRpcError(parsed, "Could not transfer workspace ownership.");
  }
  return parsed;
}
