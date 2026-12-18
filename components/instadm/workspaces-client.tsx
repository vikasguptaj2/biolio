"use client";

import Link from "next/link";
import { useState } from "react";
import { useRouter } from "next/navigation";
import {
  AlertCircle,
  CheckCircle2,
  Edit3,
  Layers,
  LogOut,
  Plus,
  Settings,
  Trash2,
} from "lucide-react";
import type { InstadmWorkspaceSummary } from "@/lib/server/instadm/access";
import { useIsHydrated } from "@/components/auth/use-is-hydrated";
import { useInstadmI18n } from "@/components/instadm/i18n-context";
import { InstadmPageHeader } from "@/components/instadm/primitives";

interface InstadmWorkspacesClientProps {
  initialWorkspaces: InstadmWorkspaceSummary[];
  initialActiveId: string | null;
}

export function InstadmWorkspacesClient({
  initialWorkspaces,
  initialActiveId,
}: InstadmWorkspacesClientProps) {
  const router = useRouter();
  const hydrated = useIsHydrated();
  const { messages, t } = useInstadmI18n();
  const [newName, setNewName] = useState("");
  const [newRole, setNewRole] = useState("Creator / Influencer");
  const [creating, setCreating] = useState(false);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);

  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    if (creating || !newName.trim()) return;
    setCreating(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/instadm/workspaces", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: newName.trim(),
          creatorRole: newRole,
          select: true,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(json?.error?.message || "Could not create team workspace.");
        return;
      }
      setNewName("");
      setNotice(`Created and switched to team workspace "${json.workspace?.name || newName}".`);
      router.refresh();
    } catch {
      setError("Network error while creating workspace.");
    } finally {
      setCreating(false);
    }
  }

  async function handleSwitch(workspaceId: string) {
    if (busyId) return;
    setBusyId(workspaceId);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/instadm/workspaces/switch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ workspaceId }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(json?.error?.message || "Could not switch workspace.");
        return;
      }
      setNotice(`Switched active workspace to "${json.activeWorkspace?.name || workspaceId}".`);
      router.refresh();
    } catch {
      setError("Network error switching workspace.");
    } finally {
      setBusyId(null);
    }
  }

  async function handleRename(workspaceId: string) {
    if (busyId || !editName.trim()) return;
    setBusyId(workspaceId);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(`/api/instadm/workspaces/${workspaceId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: editName.trim() }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(json?.error?.message || "Could not rename workspace.");
        return;
      }
      setEditingId(null);
      setEditName("");
      setNotice("Workspace name updated.");
      router.refresh();
    } catch {
      setError("Network error updating workspace.");
    } finally {
      setBusyId(null);
    }
  }

  async function handleLeave(ws: InstadmWorkspaceSummary) {
    if (busyId) return;
    if (!window.confirm(`Leave workspace "${ws.name}"?`)) return;
    setBusyId(ws.id);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(`/api/instadm/workspaces/${ws.id}/leave`, {
        method: "POST",
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(json?.error?.message || "Could not leave workspace.");
        return;
      }
      setNotice(`Left workspace "${ws.name}".`);
      router.refresh();
    } catch {
      setError("Network error leaving workspace.");
    } finally {
      setBusyId(null);
    }
  }

  async function handleCloseTeam(ws: InstadmWorkspaceSummary) {
    if (busyId) return;
    if (
      !window.confirm(
        `Permanently close team workspace "${ws.name}"? Your personal BioLink workspace stays intact.`
      )
    ) {
      return;
    }
    setBusyId(ws.id);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(`/api/instadm/workspaces/${ws.id}`, {
        method: "DELETE",
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(json?.error?.message || "Could not close team workspace.");
        return;
      }
      setNotice(`Closed team workspace "${ws.name}".`);
      router.refresh();
    } catch {
      setError("Network error closing workspace.");
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="space-y-6" data-hydrated={hydrated ? "true" : "false"}>
      <InstadmPageHeader
        title={messages.workspaces.pageTitle}
        subtitle={messages.workspaces.pageSubtitle}
        actions={
          initialActiveId ? (
            <Link
              href="/dashboard/automation/settings"
              className="inline-flex min-h-10 items-center gap-1.5 rounded-xl border border-[#dfd5c7] bg-[#fffdf8] px-3.5 py-2 text-xs font-bold text-[#211b29] hover:bg-[#f5ede2]"
            >
              <Settings className="h-3.5 w-3.5" aria-hidden="true" />
              {messages.nav.settings}
            </Link>
          ) : null
        }
      />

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

      {/* Create Workspace Form */}
      <form
        onSubmit={handleCreate}
        className="rounded-2xl border border-[#e5dcd1] bg-[#fffdf8] p-6 space-y-4"
      >
        <div className="flex items-center gap-2">
          <Plus className="h-4 w-4 text-[#f36b3f]" aria-hidden="true" />
          <h2 className="font-editorial text-xl font-bold text-[#211b29]">
            {messages.workspaces.createHeading}
          </h2>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="create-ws-name" className="block text-xs font-bold text-[#211b29] mb-1.5">
              {messages.workspaces.nameLabel}
            </label>
            <input
              id="create-ws-name"
              type="text"
              required
              maxLength={80}
              placeholder={messages.workspaces.namePlaceholder}
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              disabled={creating}
              className="w-full rounded-lg border border-[#e5dcd1] bg-[#f4efe7] px-3.5 py-2.5 text-xs text-[#211b29]"
            />
          </div>
          <div>
            <label htmlFor="create-ws-role" className="block text-xs font-bold text-[#211b29] mb-1.5">
              {messages.workspaces.focusLabel}
            </label>
            <select
              id="create-ws-role"
              value={newRole}
              onChange={(e) => setNewRole(e.target.value)}
              disabled={creating}
              className="w-full rounded-lg border border-[#e5dcd1] bg-[#f4efe7] px-3.5 py-2.5 text-xs text-[#211b29]"
            >
              <option value="Creator / Influencer">Creator / Influencer</option>
              <option value="Brand / E-commerce">Brand / E-commerce</option>
              <option value="Agency / Management">Agency / Management</option>
            </select>
          </div>
        </div>
        <button
          type="submit"
          disabled={creating || !newName.trim()}
          className="inline-flex items-center gap-2 rounded-lg bg-[#211b29] px-4 py-2 text-xs font-bold text-white hover:bg-[#3a3040] disabled:opacity-50 cursor-pointer"
        >
          <Layers className="h-3.5 w-3.5" aria-hidden="true" />
          {creating
            ? messages.workspaces.creatingButton
            : messages.workspaces.createButton}
        </button>
      </form>

      {/* Workspaces List */}
      <section className="space-y-3">
        <h2 className="font-editorial text-xl font-bold text-[#211b29]">
          {t(messages.workspaces.listHeading, {
            count: initialWorkspaces.length,
          })}
        </h2>
        <div className="space-y-3">
          {initialWorkspaces.map((ws) => {
            const isActive = ws.id === initialActiveId;
            const isEditing = editingId === ws.id;
            const canRename = ws.permissions.includes("workspace.update");
            const canDelete =
              ws.permissions.includes("workspace.delete") &&
              ws.workspaceKind === "team";

            return (
              <div
                key={ws.id}
                data-testid={`workspace-card-${ws.id}`}
                className={`rounded-2xl border p-5 transition-colors ${
                  isActive
                    ? "border-[#f36b3f] bg-[#fffdf8] shadow-xs"
                    : "border-[#e5dcd1] bg-[#fffdf8]"
                }`}
              >
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div className="space-y-1 min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-base font-bold text-[#211b29]">
                        {ws.name}
                      </span>
                      <span className="rounded-full bg-[#f4efe7] px-2.5 py-0.5 text-[10px] font-bold uppercase text-[#574f5b]">
                        {ws.workspaceKind}
                      </span>
                      <span className="rounded-full bg-[#efe7fb] px-2.5 py-0.5 text-[10px] font-bold text-[#4a3573]">
                        {ws.displayRole}
                      </span>
                      {ws.isPrimaryBio && (
                        <span className="rounded-full bg-[#e4f1eb] px-2.5 py-0.5 text-[10px] font-bold text-[#277a67]">
                          {messages.workspaces.primaryBioBadge}
                        </span>
                      )}
                      {isActive && (
                        <span className="rounded-full bg-[#f36b3f]/15 px-2.5 py-0.5 text-[10px] font-bold text-[#c4471e]">
                          {messages.workspaces.activeBadge}
                        </span>
                      )}
                    </div>
                    <p className="font-mono text-[11px] text-[#7c727e]">
                      slug: {ws.slug} · id: {ws.id}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {!isActive && (
                      <button
                        type="button"
                        disabled={busyId === ws.id}
                        onClick={() => void handleSwitch(ws.id)}
                        className="rounded-lg bg-[#211b29] px-3 py-1.5 text-xs font-bold text-white hover:bg-[#3a3040] disabled:opacity-50 cursor-pointer"
                      >
                        {messages.workspaces.switchButton}
                      </button>
                    )}
                    {canRename && (
                      <button
                        type="button"
                        onClick={() => {
                          setEditingId(isEditing ? null : ws.id);
                          setEditName(ws.name);
                        }}
                        className="inline-flex items-center gap-1 rounded-lg border border-[#d6ccbe] bg-white px-3 py-1.5 text-xs font-bold text-[#211b29] hover:bg-[#f5ede2] cursor-pointer"
                      >
                        <Edit3 className="h-3.5 w-3.5" aria-hidden="true" />
                        {messages.workspaces.renameButton}
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={busyId === ws.id}
                      onClick={() => void handleLeave(ws)}
                      className="inline-flex items-center gap-1 rounded-lg border border-[#d6ccbe] bg-white px-3 py-1.5 text-xs font-bold text-[#6b606e] hover:text-[#211b29] disabled:opacity-50 cursor-pointer"
                    >
                      <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                      {messages.workspaces.leaveButton}
                    </button>
                    {canDelete && (
                      <button
                        type="button"
                        disabled={busyId === ws.id}
                        onClick={() => void handleCloseTeam(ws)}
                        className="inline-flex items-center gap-1 rounded-lg border border-[#f5c2c7] bg-white px-3 py-1.5 text-xs font-bold text-[#842029] hover:bg-[#fce8df] disabled:opacity-50 cursor-pointer"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        {messages.workspaces.closeButton}
                      </button>
                    )}
                  </div>
                </div>

                {isEditing && (
                  <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-[#eee6dc] pt-4">
                    <label htmlFor={`rename-${ws.id}`} className="sr-only">
                      New workspace name
                    </label>
                    <input
                      id={`rename-${ws.id}`}
                      type="text"
                      maxLength={80}
                      value={editName}
                      onChange={(e) => setEditName(e.target.value)}
                      className="min-w-60 rounded-lg border border-[#e5dcd1] bg-[#f4efe7] px-3 py-1.5 text-xs text-[#211b29]"
                    />
                    <button
                      type="button"
                      disabled={busyId === ws.id || !editName.trim()}
                      onClick={() => void handleRename(ws.id)}
                      className="rounded-lg bg-[#f36b3f] px-3 py-1.5 text-xs font-bold text-white disabled:opacity-50 cursor-pointer"
                    >
                      Save name
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditingId(null)}
                      className="px-2 py-1.5 text-xs font-bold text-[#7c727e] cursor-pointer"
                    >
                      Cancel
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}
