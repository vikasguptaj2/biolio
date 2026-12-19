import { redirect } from "next/navigation";
import { WorkspaceSettingsClient } from "@/components/instadm/workspace-settings-client";
import type { BufferStatusDto } from "@/lib/instadm/automation-schemas";
import {
  requireInstadmWorkspaceAccess,
  resolveInstadmAccessSnapshot,
} from "@/lib/server/instadm/access";
import type { AuditLogPageDto } from "@/lib/server/instadm/audit/core";
import { listWorkspaceAuditLogs } from "@/lib/server/instadm/audit/service";
import { getBufferStatus } from "@/lib/server/instadm/buffer/service";
import type { InstadmNotificationPreferencesDto } from "@/lib/server/instadm/notifications/core";
import {
  getWorkspaceNotificationPreferences,
  isOperationalMailConfigured,
} from "@/lib/server/instadm/notifications/service";

export const instant = false;

const EMPTY_BUFFER_STATUS: BufferStatusDto = {
  connected: false,
  organizationId: null,
  organizationName: null,
  lastSyncedAt: null,
  lastError: null,
};

const EMPTY_AUDIT_PAGE: AuditLogPageDto = {
  items: [],
  nextCursor: null,
  hasMore: false,
};

export default async function InstadmWorkspaceSettingsPage() {
  const snapshot = await resolveInstadmAccessSnapshot();
  if (!snapshot.userId) {
    redirect("/signin");
  }

  const activeWs = snapshot.activeWorkspace;
  if (!activeWs) {
    return (
      <WorkspaceSettingsClient
        key="no-ws"
        snapshot={snapshot}
        bufferStatus={EMPTY_BUFFER_STATUS}
        canReadAudit={false}
        initialAuditPage={EMPTY_AUDIT_PAGE}
      />
    );
  }

  const hasAuditPermission = activeWs.permissions.includes("audit.read");
  let bufferStatus: BufferStatusDto = EMPTY_BUFFER_STATUS;
  let initialAuditPage: AuditLogPageDto = EMPTY_AUDIT_PAGE;
  let initialNotificationPreferences: InstadmNotificationPreferencesDto | null =
    null;
  const mailConfigured = isOperationalMailConfigured();

  if (snapshot.mode !== "DISABLED" && !activeWs.instadmPaused) {
    try {
      const readCtx = await requireInstadmWorkspaceAccess({
        workspaceId: activeWs.id,
        permission: hasAuditPermission ? "audit.read" : "workspace.read",
      });
      const [buf, audit, notifPrefs] = await Promise.all([
        readCtx.permissions.includes("automations.read")
          ? getBufferStatus(readCtx).catch(() => EMPTY_BUFFER_STATUS)
          : Promise.resolve(EMPTY_BUFFER_STATUS),
        readCtx.permissions.includes("audit.read")
          ? listWorkspaceAuditLogs(readCtx, { limit: 25 }).catch(() => EMPTY_AUDIT_PAGE)
          : Promise.resolve(EMPTY_AUDIT_PAGE),
        getWorkspaceNotificationPreferences(readCtx, "en").catch(() => null),
      ]);
      bufferStatus = buf;
      initialAuditPage = audit;
      initialNotificationPreferences = notifPrefs;
    } catch {
      bufferStatus = EMPTY_BUFFER_STATUS;
      initialAuditPage = EMPTY_AUDIT_PAGE;
      initialNotificationPreferences = null;
    }
  }

  return (
    <WorkspaceSettingsClient
      key={activeWs.id}
      snapshot={snapshot}
      bufferStatus={bufferStatus}
      canReadAudit={hasAuditPermission && snapshot.mode !== "DISABLED"}
      initialAuditPage={initialAuditPage}
      initialNotificationPreferences={initialNotificationPreferences}
      mailConfigured={mailConfigured}
    />
  );
}
