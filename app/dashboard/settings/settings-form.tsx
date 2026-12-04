"use client";

import { useState } from "react";
import {
  Settings,
  Save,
  CheckCircle2,
} from "lucide-react";
import { saveWorkspaceSettings } from "./save";

export function WorkspaceSettingsForm({ name, role, handle, editable }: { name: string; role: string; handle: string | null; editable: boolean }) {
  const [saving, setSaving] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [workspaceName, setWorkspaceName] = useState(name);
  const [creatorRole, setCreatorRole] = useState(role);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editable) return;
    setSaving(true);
    setStatusMsg(null);
    try {
      const result = await saveWorkspaceSettings(workspaceName, creatorRole);
      setFailed(!result.ok);
      setStatusMsg(result.message);
    } catch {
      setFailed(true);
      setStatusMsg("Workspace settings could not be saved. Please try again.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="p-6 lg:p-10 max-w-4xl mx-auto space-y-8">
      <div>
        <div className="inline-flex items-center gap-2 rounded-full border border-[#e5dcd1] bg-[#fffdf8] px-3 py-1 text-xs font-bold text-[#c45a3a] mb-2 shadow-xs">
          <Settings className="h-3.5 w-3.5 text-[#f36b3f]" />
          WORKSPACE CONFIGURATION
        </div>
        <h1 className="font-editorial text-3xl sm:text-4xl font-bold text-[#211b29]">
          Settings & Identity
        </h1>
        <p className="text-xs text-[#7c727e]">
          Manage the name and creator role for this workspace.
        </p>
      </div>

      <div className="rounded-2xl border border-[#e5dcd1] bg-[#fffdf8] p-8 shadow-xs">
        {statusMsg && (
          <div role="status" className={failed ? "mb-6 rounded-lg bg-red-50 p-3 text-sm text-red-800" : "mb-6 flex items-center gap-2 rounded-lg bg-[#e4f1eb] p-3 text-sm text-[#277a67]"}>
            {!failed && <CheckCircle2 className="h-4 w-4 shrink-0" />}
            <span>{statusMsg}</span>
          </div>
        )}

        {!editable && <p className="mb-4 text-sm">Workspace owners can change these settings.</p>}
        <form onSubmit={handleSave} className="space-y-5 max-w-lg">
          <div>
            <label htmlFor="workspace-display-name" className="block text-xs font-bold text-[#211b29] mb-1.5">
              Workspace Display Name
            </label>
            <input
              id="workspace-display-name"
              name="workspaceName"
              type="text"
              required disabled={!editable} maxLength={100}
              value={workspaceName}
              onChange={(e) => setWorkspaceName(e.target.value)}
              className="w-full rounded-lg border border-[#e5dcd1] bg-[#f4efe7] px-3.5 py-2.5 text-xs text-[#211b29] focus:outline-none focus:border-[#f36b3f]"
            />
          </div>

          <div>
            <span className="block text-xs font-bold text-[#211b29] mb-1.5">
              Portfolio handle
            </span>
            <div className="flex items-center rounded-lg border border-[#e5dcd1] bg-[#eae2dc] px-3.5 py-2.5 text-xs text-[#7c727e]">
              <span className="font-semibold text-[#a99ca7] mr-1">
                /
              </span>
              <span className="font-mono font-bold text-[#211b29]">{handle || "Unavailable"}</span>
            </div>
            <p className="mt-1 text-[11px] text-[#7c727e]">
              Publish your portfolio from the website studio to share this address.
            </p>
          </div>

          <div>
            <label htmlFor="workspace-creator-role" className="block text-xs font-bold text-[#211b29] mb-1.5">
              Creator Persona
            </label>
            <select
              id="workspace-creator-role"
              name="creatorRole"
              disabled={!editable}
              value={creatorRole}
              onChange={(e) => setCreatorRole(e.target.value)}
              className="w-full rounded-lg border border-[#e5dcd1] bg-[#f4efe7] px-3.5 py-2.5 text-xs text-[#211b29] focus:outline-none focus:border-[#f36b3f]"
            >
              <option value="Creator / Influencer">Creator / Influencer</option>
              <option value="Fashion / Model / Stylist">Fashion / Model / Stylist</option>
              <option value="Photographer / Artist">Photographer / Artist</option>
              <option value="Writer / Journalist">Writer / Journalist</option>
              <option value="Culinary / Hospitality">Culinary / Hospitality</option>
              <option value="Brand / E-commerce">Brand / E-commerce</option>
            </select>
          </div>

          <div className="pt-4 border-t border-[#eee6dc]">
            <button
              type="submit"
              disabled={saving || !editable}
              className="inline-flex items-center gap-2 rounded-lg bg-[#f36b3f] px-5 py-2.5 text-xs font-bold text-white shadow-xs hover:bg-[#ee7048] disabled:opacity-50 transition-all"
            >
              <Save className="h-3.5 w-3.5" />
              {saving ? "Saving..." : "Save Changes"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
