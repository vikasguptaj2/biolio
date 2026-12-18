import "server-only";
import { getInstadmProviderEnv, type InstadmProviderEnvConfig } from "@/lib/server/config/env";
import {
  parseStrictProviderMode,
  type InstadmOperatingMode,
} from "@/lib/instadm/access-policy";
import { RouteAccessError } from "@/lib/server/http/guard";
import { createLiveInstagramProvider } from "@/lib/server/instadm/providers/instagram/instagram.provider";
import { SandboxInstagramProvider } from "@/lib/server/instadm/providers/sandbox/sandbox-instagram.provider";
import type {
  ChannelProvider,
  InstadmProviderMode,
} from "@/lib/server/instadm/providers/types";

export function resolveInstagramProviderForMode(
  mode: InstadmOperatingMode,
  options?: {
    envConfig?: InstadmProviderEnvConfig;
    fetchImpl?: typeof fetch;
  }
): ChannelProvider {
  const envConfig = options?.envConfig ?? getInstadmProviderEnv();

  if (mode === "SANDBOX") {
    if (envConfig.nodeEnv === "production") {
      throw new RouteAccessError(
        403,
        "SANDBOX_FORBIDDEN_IN_PRODUCTION",
        "Sandbox Instagram provider cannot run in production."
      );
    }
    return new SandboxInstagramProvider();
  }

  if (mode === "LIVE") {
    return createLiveInstagramProvider({
      envConfig,
      fetchImpl: options?.fetchImpl,
    });
  }

  throw new RouteAccessError(
    403,
    "INSTADM_DISABLED",
    "InstaDM provider access is currently disabled."
  );
}

export function resolveInstagramProviderForConnectionMode(
  providerMode: InstadmProviderMode,
  options?: {
    envConfig?: InstadmProviderEnvConfig;
    fetchImpl?: typeof fetch;
  }
): ChannelProvider {
  const operatingMode: InstadmOperatingMode =
    providerMode === "sandbox"
      ? "SANDBOX"
      : providerMode === "live"
        ? "LIVE"
        : "DISABLED";
  return resolveInstagramProviderForMode(operatingMode, options);
}

export function assertConnectionMatchesOperatingMode(
  workspaceMode: InstadmOperatingMode,
  connectionProviderMode: string
): InstadmProviderMode {
  const normalized = parseStrictProviderMode(connectionProviderMode);
  if (!normalized) {
    throw new RouteAccessError(
      500,
      "INVALID_PROVIDER_MODE",
      "Connection record has an invalid provider mode."
    );
  }

  if (workspaceMode === "DISABLED") {
    throw new RouteAccessError(
      403,
      "INSTADM_DISABLED",
      "InstaDM is disabled in the current environment."
    );
  }

  if (workspaceMode !== "SANDBOX" && workspaceMode !== "LIVE") {
    throw new RouteAccessError(
      500,
      "INVALID_OPERATING_MODE",
      "Workspace operating mode could not be validated."
    );
  }

  const expectedMode: InstadmProviderMode =
    workspaceMode === "SANDBOX" ? "sandbox" : "live";

  if (normalized !== expectedMode) {
    throw new RouteAccessError(
      409,
      "PROVIDER_MODE_MISMATCH",
      expectedMode === "sandbox"
        ? "This connection is a live Meta account and is isolated from sandbox mode."
        : "Sandbox practice accounts cannot be used in live Instagram mode."
    );
  }

  return normalized;
}
