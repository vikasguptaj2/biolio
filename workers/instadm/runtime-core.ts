/**
 * Pure worker CLI argument parser, safety gate evaluator, and polling
 * cadence calculator for Biolio InstaDM standalone worker runtimes.
 *
 * Uses strictly erasable TypeScript with zero bundler aliases or runtime
 * dependencies so both Next.js/TypeScript and Node.js (`--test` / CLI) load it cleanly.
 */

export interface WorkerCliOptions {
  mode: "sandbox" | "live";
  once: boolean;
  maxCycles: number | null;
  batchSize: number;
  leaseSeconds: number;
  pollMs: number;
  reclaimEveryCycles: number;
  workerId: string | null;
  baseUrl: string;
}

export interface WorkerRuntimeSafetyInput {
  targetMode: "sandbox" | "live";
  nodeEnv: string;
  instadmModeRaw: string;
  automationPaused: boolean;
  liveAutomationEnabled: boolean;
  policyAllowed: boolean;
  policyCode: string;
  policyReason: string;
}

export interface WorkerRuntimeSafetyDecision {
  allowed: boolean;
  code: string;
  reason: string;
}

function readFlagValue(argv: readonly string[], flag: string): string | null {
  const prefix = `${flag}=`;
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token.startsWith(prefix)) {
      return token.slice(prefix.length);
    }
    if (token === flag && i + 1 < argv.length) {
      return argv[i + 1];
    }
  }
  return null;
}

function hasFlag(argv: readonly string[], flag: string): boolean {
  return argv.includes(flag) || argv.some((t) => t.startsWith(`${flag}=`));
}

function clampInt(
  raw: string | null,
  fallback: number,
  min: number,
  max: number
): number {
  if (!raw || raw.trim() === "") return fallback;
  const parsed = Number.parseInt(raw.trim(), 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(Math.max(Math.trunc(parsed), min), max);
}

export function parseWorkerCliArgs(
  argv: readonly string[],
  env: Record<string, string | undefined> = {}
): WorkerCliOptions {
  const rawMode = (
    readFlagValue(argv, "--mode") ??
    env.INSTADM_MODE ??
    "sandbox"
  )
    .trim()
    .toLowerCase();
  const mode: "sandbox" | "live" = rawMode === "live" ? "live" : "sandbox";

  const once = hasFlag(argv, "--once");
  const maxCyclesRaw = readFlagValue(argv, "--max-cycles");
  const maxCycles = once
    ? 1
    : maxCyclesRaw
      ? clampInt(maxCyclesRaw, 1, 1, 100_000)
      : null;

  const batchSize = clampInt(readFlagValue(argv, "--batch-size"), 10, 1, 50);
  const leaseSeconds = clampInt(
    readFlagValue(argv, "--lease-seconds"),
    60,
    15,
    300
  );
  const pollMs = clampInt(readFlagValue(argv, "--poll-ms"), 3000, 250, 60_000);
  const reclaimEveryCycles = clampInt(
    readFlagValue(argv, "--reclaim-every"),
    5,
    1,
    100
  );
  const workerIdRaw = readFlagValue(argv, "--worker-id");
  const workerId =
    workerIdRaw && workerIdRaw.trim()
      ? workerIdRaw.trim().slice(0, 80)
      : null;
  const baseUrlRaw =
    readFlagValue(argv, "--base-url") ??
    env.INSTADM_WORKER_BASE_URL ??
    env.NEXT_PUBLIC_SITE_URL ??
    "http://127.0.0.1:3000";

  return {
    mode,
    once,
    maxCycles,
    batchSize,
    leaseSeconds,
    pollMs,
    reclaimEveryCycles,
    workerId,
    baseUrl: baseUrlRaw.replace(/\/+$/, ""),
  };
}

export function buildWorkerInstanceId(params: {
  mode: "sandbox" | "live";
  hostname?: string | null;
  pid?: number;
}): string {
  const safeHost = (params.hostname || "local")
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, "-")
    .replace(/-+/g, "-")
    .slice(0, 24);
  const pid = Number.isFinite(params.pid) ? Math.trunc(params.pid!) : 0;
  return `instadm-${params.mode}-${safeHost}-${pid}`;
}

export function validateWorkerRuntimeConfig(
  input: WorkerRuntimeSafetyInput
): WorkerRuntimeSafetyDecision {
  const nodeEnv = input.nodeEnv.trim().toLowerCase();
  const instadmMode = input.instadmModeRaw.trim().toLowerCase();

  if (input.targetMode === "sandbox" && nodeEnv === "production") {
    return {
      allowed: false,
      code: "SANDBOX_FORBIDDEN_IN_PRODUCTION",
      reason: "Sandbox worker execution is strictly forbidden in production.",
    };
  }

  if (input.targetMode === "live" && input.automationPaused) {
    return {
      allowed: false,
      code: "LIVE_AUTOMATION_PAUSED",
      reason:
        "CREATOR_PILOT.automationPaused is true; live outbound workers stay halted.",
    };
  }

  if (input.targetMode === "live" && !input.liveAutomationEnabled) {
    return {
      allowed: false,
      code: "LIVE_AUTOMATION_ENV_DISABLED",
      reason: "LIVE_AUTOMATION_ENABLED must be true for live worker execution.",
    };
  }

  if (instadmMode && instadmMode !== input.targetMode) {
    return {
      allowed: false,
      code: "MODE_MISMATCH",
      reason: `Worker target mode '${input.targetMode}' conflicts with INSTADM_MODE='${instadmMode}'.`,
    };
  }

  if (!input.policyAllowed) {
    return {
      allowed: false,
      code: input.policyCode,
      reason: input.policyReason,
    };
  }

  return {
    allowed: true,
    code: "ALLOWED",
    reason: "Worker dispatch policy satisfied.",
  };
}

export function computeWorkerPollDelayMs(params: {
  claimedTotal: number;
  batchSize: number;
  pollMs: number;
  randomValue?: number;
}): number {
  if (params.claimedTotal >= params.batchSize && params.batchSize > 0) {
    return 150;
  }
  const base = Math.min(Math.max(params.pollMs, 250), 60_000);
  const rand =
    typeof params.randomValue === "number" && Number.isFinite(params.randomValue)
      ? Math.min(Math.max(params.randomValue, 0), 1)
      : 0.5;
  const jitterFactor = 0.9 + rand * 0.2;
  return Math.round(base * jitterFactor);
}
