"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { useIsHydrated } from "@/components/auth/use-is-hydrated";
import { useInstadmI18n } from "@/components/instadm/i18n-context";
import { InstadmPageHeader } from "@/components/instadm/primitives";
import { formatUtcDateTime } from "@/components/instadm/ui-helpers";
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Copy,
  Crown,
  Mail,
  RefreshCw,
  Trash2,
  UserPlus,
  Users,
} from "lucide-react";
import type { InstadmWorkspaceSummary } from "@/lib/server/instadm/access";
import type { PendingInvitationItem } from "@/lib/server/instadm/invitations";
import type { InstadmMemberItem } from "@/lib/server/instadm/workspaces";

interface InstadmTeamClientProps {
  activeWorkspace: InstadmWorkspaceSummary | null;
  currentUserId: string;
  initialMembers: InstadmMemberItem[];
  initialInvitations: PendingInvitationItem[];
}

export function InstadmTeamClient({
  activeWorkspace,
  currentUserId,
  initialMembers,
  initialInvitations,
}: InstadmTeamClientProps) {
  const router = useRouter();
  const hydrated = useIsHydrated();
  const { locale, messages, t } = useInstadmI18n();
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteRole, setInviteRole] = useState<"admin" | "member">("member");
  const [inviting, setInviting] = useState(false);

  const [createdInviteInfo, setCreatedInviteInfo] = useState<{
    acceptUrl: string;
    emailDelivered: boolean;
    deliveryReason: string | null;
    email: string;
  } | null>(null);
  const [copiedLink, setCopiedLink] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  if (!activeWorkspace) {
    return (
      <section className="rounded-2xl border border-[#e5dcd1] bg-[#fffdf8] p-8 space-y-3">
        <h1 className="font-editorial text-2xl font-bold text-[#211b29]">
          Select a workspace to manage team access
        </h1>
        <p className="text-xs text-[#6b606e]">
          Choose an active workspace first on the{" "}
          <Link href="/dashboard/automation/workspaces" className="underline font-bold">
            Workspaces page
          </Link>
          .
        </p>
      </section>
    );
  }

  const canInvite = activeWorkspace.permissions.includes("members.invite");
  const canManageRoles = activeWorkspace.permissions.includes("members.manage_roles");
  const canTransfer = activeWorkspace.permissions.includes("workspace.transfer_ownership");

  async function handleInvite(e: React.FormEvent) {
    e.preventDefault();
    if (!activeWorkspace || inviting || !inviteEmail.trim()) return;
    setInviting(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(
        `/api/instadm/workspaces/${activeWorkspace.id}/invitations`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            email: inviteEmail.trim(),
            role: inviteRole,
          }),
        }
      );
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(json?.error?.message || "Could not create invitation.");
        return;
      }
      setCreatedInviteInfo({
        acceptUrl: json.acceptUrl,
        emailDelivered: Boolean(json.emailDelivered),
        deliveryReason: json.deliveryReason || null,
        email: json.invitation?.email || inviteEmail.trim(),
      });
      setInviteEmail("");
      setNotice(
        json.emailDelivered
          ? `Invitation email sent to ${json.invitation?.email}.`
          : `Invitation created for ${json.invitation?.email}. Copy the shareable invite link below.`
      );
      router.refresh();
    } catch {
      setError("Network error sending invitation.");
    } finally {
      setInviting(false);
    }
  }

  async function handleResend(invitationId: string) {
    if (busyKey) return;
    setBusyKey(`resend:${invitationId}`);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(`/api/instadm/invitations/${invitationId}/resend`, {
        method: "POST",
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(json?.error?.message || "Could not resend invitation.");
        return;
      }
      setCreatedInviteInfo({
        acceptUrl: json.acceptUrl,
        emailDelivered: Boolean(json.emailDelivered),
        deliveryReason: json.deliveryReason || null,
        email: json.invitation?.email || "",
      });
      setNotice(
        json.emailDelivered
          ? "Invitation link rotated and email delivered."
          : "Invitation link rotated (manual link sharing required)."
      );
      router.refresh();
    } catch {
      setError("Network error rotating invitation link.");
    } finally {
      setBusyKey(null);
    }
  }

  async function handleRevoke(invitationId: string) {
    if (busyKey) return;
    setBusyKey(`revoke:${invitationId}`);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(`/api/instadm/invitations/${invitationId}`, {
        method: "DELETE",
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(json?.error?.message || "Could not revoke invitation.");
        return;
      }
      setNotice("Invitation revoked.");
      router.refresh();
    } catch {
      setError("Network error revoking invitation.");
    } finally {
      setBusyKey(null);
    }
  }

  async function handleRoleChange(memberId: string, role: string) {
    if (!activeWorkspace || busyKey) return;
    setBusyKey(`role:${memberId}`);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(
        `/api/instadm/workspaces/${activeWorkspace.id}/members/${memberId}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ role }),
        }
      );
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(json?.error?.message || "Could not change member role.");
        return;
      }
      setNotice("Member role updated.");
      router.refresh();
    } catch {
      setError("Network error updating member role.");
    } finally {
      setBusyKey(null);
    }
  }

  async function handleRemoveMember(member: InstadmMemberItem) {
    if (!activeWorkspace || busyKey) return;
    if (!window.confirm(`Remove ${member.email} from ${activeWorkspace.name}?`)) return;
    setBusyKey(`remove:${member.userId}`);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(
        `/api/instadm/workspaces/${activeWorkspace.id}/members/${member.userId}`,
        { method: "DELETE" }
      );
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(json?.error?.message || "Could not remove member.");
        return;
      }
      setNotice(`Removed ${member.email} from workspace.`);
      router.refresh();
    } catch {
      setError("Network error removing member.");
    } finally {
      setBusyKey(null);
    }
  }

  async function handleTransferOwnership(member: InstadmMemberItem) {
    if (!activeWorkspace || busyKey) return;
    if (
      !window.confirm(
        `Transfer primary workspace ownership of "${activeWorkspace.name}" to ${member.email}?`
      )
    ) {
      return;
    }
    setBusyKey(`transfer:${member.userId}`);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(
        `/api/instadm/workspaces/${activeWorkspace.id}/transfer`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ targetUserId: member.userId }),
        }
      );
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(json?.error?.message || "Could not transfer ownership.");
        return;
      }
      setNotice(`Ownership transferred to ${member.email}.`);
      router.refresh();
    } catch {
      setError("Network error transferring ownership.");
    } finally {
      setBusyKey(null);
    }
  }

  return (
    <div className="space-y-6" data-hydrated={hydrated ? "true" : "false"}>
      <InstadmPageHeader
        title={t(messages.team.pageTitle, { name: activeWorkspace.name })}
      />
      <p className="-mt-4 text-xs text-[#6b606e]">
        Signed in as <strong className="text-[#211b29]">{activeWorkspace.displayRole}</strong>. Owners manage roles and ownership; Admins manage invitations; Members have read-only team visibility.
      </p>

      {error && (
        <div role="alert" className="flex items-start gap-2 rounded-xl border border-[#f5c2c7] bg-[#fce8df] p-3.5 text-xs text-[#842029]">
          <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}
      {notice && (
        <div role="status" className="flex items-start gap-2 rounded-xl border border-[#badbcc] bg-[#e4f1eb] p-3.5 text-xs text-[#277a67]">
          <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
          <span>{notice}</span>
        </div>
      )}

      {createdInviteInfo && (
        <div className="rounded-2xl border border-[#e3c78d] bg-[#fdf4df] p-4 space-y-2 text-xs text-[#573e09]">
          <p className="font-bold">
            {createdInviteInfo.emailDelivered
              ? `Invitation email delivered to ${createdInviteInfo.email}`
              : `Invitation ready for ${createdInviteInfo.email} — transactional mail not configured; share this link directly:`}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <code
              data-testid="created-invitation-url"
              className="flex-1 truncate rounded-lg border border-[#e5d2a7] bg-white px-3 py-1.5 font-mono text-[11px] text-[#211b29]"
            >
              {createdInviteInfo.acceptUrl}
            </code>
            <button
              type="button"
              onClick={() => {
                void navigator.clipboard.writeText(createdInviteInfo.acceptUrl);
                setCopiedLink(true);
                setTimeout(() => setCopiedLink(false), 2500);
              }}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#211b29] px-3 py-1.5 text-xs font-bold text-white cursor-pointer"
            >
              {copiedLink ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
              {copiedLink ? "Copied" : "Copy invite link"}
            </button>
          </div>
        </div>
      )}

      {/* Invite Member Form */}
      {canInvite ? (
        <form
          onSubmit={handleInvite}
          className="rounded-2xl border border-[#e5dcd1] bg-[#fffdf8] p-6 space-y-4"
        >
          <div className="flex items-center gap-2">
            <UserPlus className="h-4 w-4 text-[#f36b3f]" aria-hidden="true" />
            <h2 className="font-editorial text-xl font-bold text-[#211b29]">
              {messages.team.inviteHeading}
            </h2>
          </div>
          <div className="grid gap-4 sm:grid-cols-[2fr_1fr_auto] sm:items-end">
            <div>
              <label htmlFor="invite-email-input" className="block text-xs font-bold text-[#211b29] mb-1.5">
                {messages.team.emailLabel}
              </label>
              <input
                id="invite-email-input"
                type="email"
                required
                placeholder={messages.team.emailPlaceholder}
                value={inviteEmail}
                onChange={(e) => setInviteEmail(e.target.value)}
                disabled={inviting}
                className="w-full rounded-lg border border-[#e5dcd1] bg-[#f4efe7] px-3.5 py-2.5 text-xs text-[#211b29]"
              />
            </div>
            <div>
              <label htmlFor="invite-role-select" className="block text-xs font-bold text-[#211b29] mb-1.5">
                {messages.team.roleLabel}
              </label>
              <select
                id="invite-role-select"
                value={inviteRole}
                onChange={(e) => setInviteRole(e.target.value as "admin" | "member")}
                disabled={inviting}
                className="w-full rounded-lg border border-[#e5dcd1] bg-[#f4efe7] px-3.5 py-2.5 text-xs text-[#211b29]"
              >
                <option value="member">Member (Collaborator)</option>
                <option value="admin">Admin</option>
              </select>
            </div>
            <button
              type="submit"
              disabled={inviting || !inviteEmail.trim()}
              className="inline-flex min-h-10 items-center justify-center gap-2 rounded-lg bg-[#f36b3f] px-4 py-2 text-xs font-bold text-white hover:bg-[#e25c30] disabled:opacity-50 cursor-pointer"
            >
              <Mail className="h-3.5 w-3.5" aria-hidden="true" />
              {inviting
                ? messages.team.creatingInviteButton
                : messages.team.createInviteButton}
            </button>
          </div>
        </form>
      ) : (
        <div className="rounded-2xl border border-[#e5dcd1] bg-[#fffdf8] p-5 text-xs text-[#6b606e]">
          {messages.team.memberReadOnlyNote}
        </div>
      )}

      {/* Active Members Roster */}
      <section className="rounded-2xl border border-[#e5dcd1] bg-[#fffdf8] p-6 space-y-4">
        <div className="flex items-center gap-2">
          <Users className="h-4 w-4 text-[#211b29]" aria-hidden="true" />
          <h2 className="font-editorial text-xl font-bold text-[#211b29]">
            {t(messages.team.membersHeading, { count: initialMembers.length })}
          </h2>
        </div>

        <div className="divide-y divide-[#eee6dc]">
          {initialMembers.map((member) => {
            const isSelf = member.userId === currentUserId;
            return (
              <div
                key={member.userId}
                data-testid={`member-row-${member.userId}`}
                className="flex flex-wrap items-center justify-between gap-3 py-3 text-xs"
              >
                <div className="space-y-0.5">
                  <div className="flex items-center gap-2">
                    <span className="font-bold text-[#211b29]">
                      {member.fullName || member.email}
                    </span>
                    {member.isPrimaryOwner && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-[#fef3c7] px-2 py-0.5 text-[10px] font-bold text-[#92400e]">
                        <Crown className="h-3 w-3" aria-hidden="true" />
                        {messages.team.primaryOwnerBadge}
                      </span>
                    )}
                    {isSelf && (
                      <span className="rounded-full bg-[#e4f1eb] px-2 py-0.5 text-[10px] font-bold text-[#277a67]">
                        {messages.team.youBadge}
                      </span>
                    )}
                  </div>
                  <p className="text-[#6b606e]">{member.email}</p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {canManageRoles && !isSelf ? (
                    <>
                      <label htmlFor={`role-select-${member.userId}`} className="sr-only">
                        Change role for {member.email}
                      </label>
                      <select
                        id={`role-select-${member.userId}`}
                        value={member.role === "owner" ? "owner" : member.role === "admin" ? "admin" : "member"}
                        disabled={busyKey === `role:${member.userId}`}
                        onChange={(e) => void handleRoleChange(member.userId, e.target.value)}
                        className="rounded-lg border border-[#e5dcd1] bg-[#f4efe7] px-2.5 py-1.5 text-xs font-semibold text-[#211b29]"
                      >
                        <option value="owner">Owner</option>
                        <option value="admin">Admin</option>
                        <option value="member">Member</option>
                      </select>
                      {canTransfer && !member.isPrimaryOwner && (
                        <button
                          type="button"
                          disabled={busyKey === `transfer:${member.userId}`}
                          onClick={() => void handleTransferOwnership(member)}
                          className="rounded-lg border border-[#d6ccbe] bg-white px-2.5 py-1.5 text-xs font-bold text-[#211b29] hover:bg-[#f5ede2] cursor-pointer"
                        >
                          {messages.team.makePrimaryOwner}
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={busyKey === `remove:${member.userId}`}
                        onClick={() => void handleRemoveMember(member)}
                        className="inline-flex items-center gap-1 rounded-lg border border-[#f5c2c7] bg-white px-2.5 py-1.5 text-xs font-bold text-[#842029] hover:bg-[#fce8df] cursor-pointer"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        {messages.team.removeButton}
                      </button>
                    </>
                  ) : (
                    <span className="rounded-full bg-[#f4efe7] px-3 py-1 text-xs font-bold text-[#211b29]">
                      {member.displayRole}
                    </span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Pending Invitations */}
      {canInvite && (
        <section className="rounded-2xl border border-[#e5dcd1] bg-[#fffdf8] p-6 space-y-4">
          <h2 className="font-editorial text-xl font-bold text-[#211b29]">
            {t(messages.team.pendingHeading, { count: initialInvitations.length })}
          </h2>
          {initialInvitations.length === 0 ? (
            <p className="text-xs text-[#6b606e]">{messages.team.noPending}</p>
          ) : (
            <div className="divide-y divide-[#eee6dc]">
              {initialInvitations.map((inv) => (
                <div
                  key={inv.id}
                  data-testid={`invitation-row-${inv.id}`}
                  className="flex flex-wrap items-center justify-between gap-3 py-3 text-xs"
                >
                  <div>
                    <p className="font-bold text-[#211b29]">
                      {inv.email}{" "}
                      <span className="ml-1 rounded-full bg-[#efe7fb] px-2 py-0.5 text-[10px] font-bold text-[#4a3573]">
                        {inv.displayRole}
                      </span>
                    </p>
                    <p className="text-[11px] text-[#6b606e] tabular-nums">
                      {messages.team.expiresPrefix} {formatUtcDateTime(inv.expiresAt, locale)}
                      {inv.invitedByName
                        ? ` · ${messages.team.invitedByPrefix} ${inv.invitedByName}`
                        : ""}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={busyKey === `resend:${inv.id}`}
                      onClick={() => void handleResend(inv.id)}
                      className="inline-flex items-center gap-1 rounded-lg border border-[#d6ccbe] bg-white px-2.5 py-1.5 text-xs font-bold text-[#211b29] hover:bg-[#f5ede2] cursor-pointer"
                    >
                      <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                      {messages.team.rotateResendButton}
                    </button>
                    <button
                      type="button"
                      disabled={busyKey === `revoke:${inv.id}`}
                      onClick={() => void handleRevoke(inv.id)}
                      className="inline-flex items-center gap-1 rounded-lg border border-[#f5c2c7] bg-white px-2.5 py-1.5 text-xs font-bold text-[#842029] hover:bg-[#fce8df] cursor-pointer"
                    >
                      {messages.team.revokeButton}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
