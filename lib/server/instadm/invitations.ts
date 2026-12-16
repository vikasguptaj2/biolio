import "server-only";
import crypto from "node:crypto";
import { sha256Hex } from "@/lib/admin-auth";
import type { WorkspaceMemberRole } from "@/lib/creator-auth-state";
import {
  getInstadmRoleDisplayName,
  normalizeInvitableRoleInput,
} from "@/lib/instadm/rbac";
import {
  buildWorkspaceInvitationEmail,
  sendTransactionalMail,
} from "@/lib/server/email/mailer";
import { RouteAccessError } from "@/lib/server/http/guard";
import {
  requireInstadmWorkspaceAccess,
  throwInstadmRpcError,
} from "@/lib/server/instadm/access";
import { createAdminClient } from "@/lib/supabase/admin";

const INVITATION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function generateInvitationToken(): {
  rawToken: string;
  tokenHash: string;
} {
  const rawToken = crypto.randomBytes(32).toString("base64url");
  return { rawToken, tokenHash: sha256Hex(rawToken) };
}

export function hashInvitationToken(rawToken: string): string {
  return sha256Hex(rawToken.trim());
}

export interface PendingInvitationItem {
  id: string;
  workspaceId: string;
  email: string;
  role: "admin" | "editor";
  displayRole: "Admin" | "Member";
  invitedByName: string | null;
  expiresAt: string;
  createdAt: string;
}

export interface InvitationPreviewInfo {
  valid: boolean;
  reasonCode: string | null;
  reasonMessage: string | null;
  workspaceId: string | null;
  workspaceName: string | null;
  email: string | null;
  role: "admin" | "editor" | null;
  displayRole: "Admin" | "Member" | null;
  expiresAt: string | null;
}

export async function listPendingWorkspaceInvitations(
  workspaceId: string
): Promise<PendingInvitationItem[]> {
  if (!UUID_REGEX.test(workspaceId)) {
    throw new RouteAccessError(400, "INVALID_WORKSPACE", "Invalid workspace identifier.");
  }

  await requireInstadmWorkspaceAccess({
    workspaceId,
    permission: "members.invite",
    allowInDisabledMode: true,
  });

  const adminDb = createAdminClient();
  const { data: rows, error } = await adminDb
    .from("instadm_workspace_invitations")
    .select("id, workspace_id, email, role, invited_by, expires_at, created_at")
    .eq("workspace_id", workspaceId)
    .is("accepted_at", null)
    .is("revoked_at", null)
    .gt("expires_at", new Date().toISOString())
    .order("created_at", { ascending: false });

  if (error) {
    throw new RouteAccessError(
      503,
      "INVITATIONS_UNAVAILABLE",
      "Pending invitations could not be loaded."
    );
  }

  const inviterIds = [
    ...new Set((rows || []).map((r) => r.invited_by).filter((id): id is string => Boolean(id))),
  ];
  const invitersRes = inviterIds.length
    ? await adminDb
        .from("user_profiles")
        .select("id, full_name, email")
        .in("id", inviterIds)
    : { data: [], error: null };

  const inviterMap = new Map(
    (invitersRes.data || []).map((p) => [p.id, p.full_name || p.email])
  );

  return (rows || []).map((row) => {
    const role = (row.role === "admin" ? "admin" : "editor") as "admin" | "editor";
    return {
      id: row.id,
      workspaceId: row.workspace_id,
      email: row.email,
      role,
      displayRole: getInstadmRoleDisplayName(role) as "Admin" | "Member",
      invitedByName: row.invited_by ? inviterMap.get(row.invited_by) ?? null : null,
      expiresAt: row.expires_at,
      createdAt: row.created_at,
    };
  });
}

export async function createWorkspaceInvitation(params: {
  workspaceId: string;
  actorUserId: string;
  email: string;
  rawRole: unknown;
  origin: string;
  ip: string;
}) {
  if (!UUID_REGEX.test(params.workspaceId)) {
    throw new RouteAccessError(400, "INVALID_WORKSPACE", "Invalid workspace identifier.");
  }

  const cleanEmail = params.email.trim().toLowerCase();
  if (!cleanEmail || cleanEmail.length > 320 || !EMAIL_REGEX.test(cleanEmail)) {
    throw new RouteAccessError(
      422,
      "INVALID_EMAIL",
      "Enter a valid email address for the invitee."
    );
  }

  const role = normalizeInvitableRoleInput(params.rawRole);
  if (!role) {
    throw new RouteAccessError(
      422,
      "INVALID_ROLE",
      "Invitations can only assign Admin or Member roles."
    );
  }

  const access = await requireInstadmWorkspaceAccess({
    workspaceId: params.workspaceId,
    permission: "members.invite",
    allowInDisabledMode: true,
  });

  const adminDb = createAdminClient();
  const rateRes = await adminDb.rpc("consume_rate_limit", {
    p_bucket_key: `instadm_inv_create:${params.workspaceId}:${sha256Hex(params.ip)}`,
    p_window_seconds: 900,
    p_max_hits: 30,
  });
  if (rateRes.error) {
    throw new RouteAccessError(
      503,
      "INVITATIONS_UNAVAILABLE",
      "Invitation rate control is unavailable."
    );
  }
  if (rateRes.data !== true) {
    throw new RouteAccessError(
      429,
      "RATE_LIMITED",
      "Too many invitations created recently. Please wait a few minutes."
    );
  }

  const { rawToken, tokenHash } = generateInvitationToken();
  const expiresAt = new Date(Date.now() + INVITATION_TTL_MS).toISOString();

  const { data, error } = await adminDb.rpc(
    "instadm_create_workspace_invitation",
    {
      p_workspace_id: params.workspaceId,
      p_actor_user_id: params.actorUserId,
      p_email: cleanEmail,
      p_role: role,
      p_token_hash: tokenHash,
      p_expires_at: expiresAt,
    }
  );
  if (error) {
    throw new RouteAccessError(
      500,
      "INVITATION_CREATE_FAILED",
      "Could not create workspace invitation."
    );
  }
  const parsed = data as Record<string, unknown> | null;
  if (!parsed || parsed.ok !== true) {
    throwInstadmRpcError(parsed, "Could not create workspace invitation.");
  }

  const inv = parsed.invitation as Record<string, unknown>;
  const acceptUrl = `${params.origin.replace(/\/+$/, "")}/invite/${rawToken}`;
  const roleLabel = getInstadmRoleDisplayName(role) as "Admin" | "Member";
  const mailContent = buildWorkspaceInvitationEmail({
    inviterName:
      (typeof inv.invited_by_name === "string" && inv.invited_by_name) ||
      access.userName ||
      access.userEmail,
    workspaceName: String(inv.workspace_name || access.workspaceName),
    roleLabel,
    acceptUrl,
  });

  const mailResult = await sendTransactionalMail({
    to: cleanEmail,
    ...mailContent,
  });

  return {
    invitation: {
      id: String(inv.id),
      workspaceId: String(inv.workspace_id),
      email: String(inv.email),
      role,
      displayRole: roleLabel,
      invitedByName:
        typeof inv.invited_by_name === "string" ? inv.invited_by_name : null,
      expiresAt: String(inv.expires_at),
      createdAt: String(inv.created_at),
    },
    acceptUrl,
    emailDelivered: mailResult.delivered,
    deliveryStatus: mailResult.delivered ? "sent" : "manual_link_required",
    deliveryReason: mailResult.reason,
  };
}

export async function resendWorkspaceInvitation(params: {
  invitationId: string;
  actorUserId: string;
  origin: string;
  ip: string;
}) {
  if (!UUID_REGEX.test(params.invitationId)) {
    throw new RouteAccessError(400, "INVALID_INVITATION", "Invalid invitation ID.");
  }

  const adminDb = createAdminClient();
  const { data: lookup, error: lookupError } = await adminDb
    .from("instadm_workspace_invitations")
    .select("id, workspace_id")
    .eq("id", params.invitationId)
    .maybeSingle();

  if (lookupError) {
    throw new RouteAccessError(
      503,
      "INVITATIONS_UNAVAILABLE",
      "Invitation could not be inspected."
    );
  }
  if (!lookup) {
    throw new RouteAccessError(404, "INVITATION_NOT_FOUND", "Invitation not found.");
  }

  const access = await requireInstadmWorkspaceAccess({
    workspaceId: lookup.workspace_id,
    permission: "members.invite",
    allowInDisabledMode: true,
  });

  const rateRes = await adminDb.rpc("consume_rate_limit", {
    p_bucket_key: `instadm_inv_resend:${lookup.id}:${sha256Hex(params.ip)}`,
    p_window_seconds: 900,
    p_max_hits: 5,
  });
  if (rateRes.error) {
    throw new RouteAccessError(
      503,
      "INVITATIONS_UNAVAILABLE",
      "Invitation rate control is unavailable."
    );
  }
  if (rateRes.data !== true) {
    throw new RouteAccessError(
      429,
      "RATE_LIMITED",
      "Too many resend attempts for this invitation."
    );
  }

  const { rawToken, tokenHash } = generateInvitationToken();
  const expiresAt = new Date(Date.now() + INVITATION_TTL_MS).toISOString();

  const { data, error } = await adminDb.rpc(
    "instadm_resend_workspace_invitation",
    {
      p_invitation_id: params.invitationId,
      p_actor_user_id: params.actorUserId,
      p_token_hash: tokenHash,
      p_expires_at: expiresAt,
    }
  );
  if (error) {
    throw new RouteAccessError(
      500,
      "INVITATION_RESEND_FAILED",
      "Could not resend workspace invitation."
    );
  }
  const parsed = data as Record<string, unknown> | null;
  if (!parsed || parsed.ok !== true) {
    throwInstadmRpcError(parsed, "Could not resend workspace invitation.");
  }

  const inv = parsed.invitation as Record<string, unknown>;
  const role = (inv.role === "admin" ? "admin" : "editor") as WorkspaceMemberRole;
  const roleLabel = getInstadmRoleDisplayName(role) as "Admin" | "Member";
  const acceptUrl = `${params.origin.replace(/\/+$/, "")}/invite/${rawToken}`;
  const mailContent = buildWorkspaceInvitationEmail({
    inviterName:
      (typeof inv.invited_by_name === "string" && inv.invited_by_name) ||
      access.userName ||
      access.userEmail,
    workspaceName: String(inv.workspace_name || access.workspaceName),
    roleLabel,
    acceptUrl,
  });

  const mailResult = await sendTransactionalMail({
    to: String(inv.email),
    ...mailContent,
  });

  return {
    invitation: {
      id: String(inv.id),
      workspaceId: String(inv.workspace_id),
      email: String(inv.email),
      role,
      displayRole: roleLabel,
      expiresAt: String(inv.expires_at),
    },
    acceptUrl,
    emailDelivered: mailResult.delivered,
    deliveryStatus: mailResult.delivered ? "sent" : "manual_link_required",
    deliveryReason: mailResult.reason,
  };
}

export async function revokeWorkspaceInvitation(params: {
  invitationId: string;
  actorUserId: string;
}) {
  if (!UUID_REGEX.test(params.invitationId)) {
    throw new RouteAccessError(400, "INVALID_INVITATION", "Invalid invitation ID.");
  }

  const adminDb = createAdminClient();
  const { data: lookup, error: lookupError } = await adminDb
    .from("instadm_workspace_invitations")
    .select("id, workspace_id")
    .eq("id", params.invitationId)
    .maybeSingle();

  if (lookupError) {
    throw new RouteAccessError(
      503,
      "INVITATIONS_UNAVAILABLE",
      "Invitation could not be inspected."
    );
  }
  if (!lookup) {
    throw new RouteAccessError(404, "INVITATION_NOT_FOUND", "Invitation not found.");
  }

  await requireInstadmWorkspaceAccess({
    workspaceId: lookup.workspace_id,
    permission: "members.revoke_invite",
    allowInDisabledMode: true,
  });

  const { data, error } = await adminDb.rpc(
    "instadm_revoke_workspace_invitation",
    {
      p_invitation_id: params.invitationId,
      p_actor_user_id: params.actorUserId,
    }
  );
  if (error) {
    throw new RouteAccessError(
      500,
      "INVITATION_REVOKE_FAILED",
      "Could not revoke workspace invitation."
    );
  }
  const parsed = data as Record<string, unknown> | null;
  if (!parsed || parsed.ok !== true) {
    throwInstadmRpcError(parsed, "Could not revoke workspace invitation.");
  }
  return parsed;
}

export async function previewInvitationByToken(
  rawToken: string
): Promise<InvitationPreviewInfo> {
  const clean = rawToken.trim();
  if (clean.length < 16 || clean.length > 128) {
    return {
      valid: false,
      reasonCode: "TOKEN_INVALID",
      reasonMessage: "This workspace invitation link is invalid.",
      workspaceId: null,
      workspaceName: null,
      email: null,
      role: null,
      displayRole: null,
      expiresAt: null,
    };
  }

  const tokenHash = hashInvitationToken(clean);
  const adminDb = createAdminClient();
  const { data: inv, error } = await adminDb
    .from("instadm_workspace_invitations")
    .select(
      "id, workspace_id, email, role, accepted_at, revoked_at, expires_at, workspaces(name, status)"
    )
    .eq("token_hash", tokenHash)
    .maybeSingle();

  if (error) {
    return {
      valid: false,
      reasonCode: "INVITATIONS_UNAVAILABLE",
      reasonMessage: "Could not verify invitation right now.",
      workspaceId: null,
      workspaceName: null,
      email: null,
      role: null,
      displayRole: null,
      expiresAt: null,
    };
  }

  if (!inv) {
    return {
      valid: false,
      reasonCode: "TOKEN_INVALID",
      reasonMessage: "This invitation link is invalid or does not exist.",
      workspaceId: null,
      workspaceName: null,
      email: null,
      role: null,
      displayRole: null,
      expiresAt: null,
    };
  }

  if (inv.accepted_at) {
    return {
      valid: false,
      reasonCode: "INVITATION_ALREADY_ACCEPTED",
      reasonMessage: "This invitation has already been accepted.",
      workspaceId: null,
      workspaceName: null,
      email: null,
      role: null,
      displayRole: null,
      expiresAt: null,
    };
  }

  if (inv.revoked_at) {
    return {
      valid: false,
      reasonCode: "INVITATION_REVOKED",
      reasonMessage: "This invitation has been revoked by a workspace admin.",
      workspaceId: null,
      workspaceName: null,
      email: null,
      role: null,
      displayRole: null,
      expiresAt: null,
    };
  }

  if (new Date(inv.expires_at).getTime() <= Date.now()) {
    return {
      valid: false,
      reasonCode: "INVITATION_EXPIRED",
      reasonMessage: "This workspace invitation has expired. Request a fresh invite.",
      workspaceId: null,
      workspaceName: null,
      email: null,
      role: null,
      displayRole: null,
      expiresAt: null,
    };
  }

  const wsObj = Array.isArray(inv.workspaces) ? inv.workspaces[0] : inv.workspaces;
  if (!wsObj || !["active", "past_due"].includes(String(wsObj.status))) {
    return {
      valid: false,
      reasonCode: "WORKSPACE_UNAVAILABLE",
      reasonMessage: "This workspace is no longer accepting members.",
      workspaceId: null,
      workspaceName: null,
      email: null,
      role: null,
      displayRole: null,
      expiresAt: null,
    };
  }

  const role = (inv.role === "admin" ? "admin" : "editor") as "admin" | "editor";
  return {
    valid: true,
    reasonCode: null,
    reasonMessage: null,
    workspaceId: inv.workspace_id,
    workspaceName: String(wsObj.name),
    email: inv.email,
    role,
    displayRole: getInstadmRoleDisplayName(role) as "Admin" | "Member",
    expiresAt: inv.expires_at,
  };
}

export async function acceptWorkspaceInvitation(params: {
  rawToken: string;
  userId: string;
  userEmail: string;
}) {
  const clean = params.rawToken.trim();
  if (clean.length < 16 || clean.length > 128) {
    throw new RouteAccessError(
      422,
      "TOKEN_INVALID",
      "Valid workspace invitation token required."
    );
  }

  const tokenHash = hashInvitationToken(clean);
  const adminDb = createAdminClient();
  const { data, error } = await adminDb.rpc(
    "instadm_accept_workspace_invitation",
    {
      p_token_hash: tokenHash,
      p_user_id: params.userId,
      p_user_email: params.userEmail,
    }
  );
  if (error) {
    throw new RouteAccessError(
      500,
      "INVITATION_ACCEPT_FAILED",
      "Could not accept workspace invitation."
    );
  }
  const parsed = data as Record<string, unknown> | null;
  if (!parsed || parsed.ok !== true) {
    throwInstadmRpcError(parsed, "Could not accept workspace invitation.");
  }
  return parsed.workspace as {
    id: string;
    name: string;
    slug: string;
    role: string;
  };
}
