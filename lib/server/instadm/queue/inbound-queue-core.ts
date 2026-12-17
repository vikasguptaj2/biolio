import type {
  operatingModeToProviderModeStrict,
  parseConfiguredEnvMode,
  parseStrictProviderMode,
  WebhookIngestionFlagsSnapshot,
} from "../../../instadm/policy-core";
import type { ResolvedWebhookConnection } from "../webhooks/account-resolver-core";
import type { WebhookProviderMode } from "../webhooks/types";
import type {
  classifyQueueFailure,
  computeRetryBackoffSeconds,
  shouldDeadLetterOnFailure,
} from "./retry-policy";
import type {
  InboundJobConsumerHandler,
  InboundQueueJob,
} from "./types";

export interface InboundExecutionDeps {
  nodeEnv: string | undefined;
  configuredEnvMode: string | undefined;
  automationPaused: boolean;
  liveAutomationEnabled: boolean;
  parseConfiguredEnvMode: typeof parseConfiguredEnvMode;
  parseStrictProviderMode: typeof parseStrictProviderMode;
  operatingModeToProviderModeStrict: typeof operatingModeToProviderModeStrict;
  classifyQueueFailure: typeof classifyQueueFailure;
  computeRetryBackoffSeconds: typeof computeRetryBackoffSeconds;
  shouldDeadLetterOnFailure: typeof shouldDeadLetterOnFailure;
  loadFlags: () => Promise<{
    flagsLoaded: boolean;
    flags: WebhookIngestionFlagsSnapshot;
  }>;
  resolveConnection: (params: {
    externalAccountId: string;
    providerMode: WebhookProviderMode;
    expectedWorkspaceId?: string;
    expectedConnectionId?: string;
  }) => Promise<ResolvedWebhookConnection>;
  renewLease: (params: {
    jobId: string;
    workerId: string;
    leaseToken: string;
    fenceToken: number;
    extendSeconds?: number;
  }) => Promise<{ ok: boolean; code: string | null }>;
  completeJob: (params: {
    jobId: string;
    workerId: string;
    leaseToken: string;
    fenceToken: number;
    eventStatus: "processed" | "ignored";
    ignoreReason?: string | null;
  }) => Promise<{ ok: boolean; code: string | null }>;
  deferJob: (params: {
    jobId: string;
    workerId: string;
    leaseToken: string;
    fenceToken: number;
    reasonCode: string;
    reasonMessage: string;
    delaySeconds: number;
  }) => Promise<{ ok: boolean; code: string | null }>;
  failJob: (params: {
    jobId: string;
    workerId: string;
    leaseToken: string;
    fenceToken: number;
    errorCode: string;
    errorMessage: string;
    retryable: boolean;
    backoffSeconds?: number;
  }) => Promise<{ ok: boolean; code: string | null; deadLettered: boolean }>;
}

export interface InboundBatchDeps extends InboundExecutionDeps {
  claimJobs: (params: {
    workerId: string;
    providerMode: WebhookProviderMode;
    batchSize: number;
    leaseSeconds: number;
    hostname?: string;
  }) => Promise<InboundQueueJob[]>;
}

export type InboundJobExecutionOutcome =
  | "processed"
  | "ignored"
  | "retried"
  | "dead_letter"
  | "deferred_live_paused"
  | "deferred_paused"
  | "lease_lost";

export interface InboundBatchProcessResult {
  paused: boolean;
  pauseReason: string | null;
  claimed: number;
  processed: number;
  ignored: number;
  retried: number;
  deadLettered: number;
  /** Count of live jobs deferred due to live automation pause (`LIVE_AUTOMATION_PAUSED`). */
  deferredLivePaused: number;
  /** Total deferred jobs across live-pause, sandbox-disabled, and killswitch/flag-unavailable deferrals. */
  deferredPaused: number;
}

/**
 * Pure fail-closed leased inbound job executor.
 * - Rejects unknown `providerMode` values cleanly.
 * - Enforces explicit live operating mode & pause controls without any bypass option.
 * - Defers paused live jobs using `deferJob` (`attempt_count - 1`) instead of burning
 *   retry budgets via `failJob`.
 * - Resolves account + workspace state INSIDE the `try/catch` boundary so transient
 *   DB errors trigger retryable failure instead of falsely marking events `ignored`.
 */
export async function executeLeasedInboundJobCore(
  job: InboundQueueJob,
  workerId: string,
  consumer: InboundJobConsumerHandler,
  deps: InboundExecutionDeps,
  options?: {
    baseRetryDelaySeconds?: number;
    leaseExtendSeconds?: number;
  }
): Promise<InboundJobExecutionOutcome> {
  const jobMode = deps.parseStrictProviderMode(job.providerMode);
  if (!jobMode) {
    const failed = await deps.failJob({
      jobId: job.id,
      workerId,
      leaseToken: job.leaseToken,
      fenceToken: job.fenceToken,
      errorCode: "INVALID_PROVIDER_MODE",
      errorMessage: `Inbound job has invalid provider_mode "${String(job.providerMode)}".`,
      retryable: false,
    });
    if (!failed.ok) return "lease_lost";
    return failed.deadLettered ? "dead_letter" : "retried";
  }

  if (jobMode === "sandbox" && deps.nodeEnv === "production") {
    const failed = await deps.failJob({
      jobId: job.id,
      workerId,
      leaseToken: job.leaseToken,
      fenceToken: job.fenceToken,
      errorCode: "SANDBOX_FORBIDDEN_IN_PRODUCTION",
      errorMessage: "Sandbox inbound job cannot run in production.",
      retryable: false,
    });
    if (!failed.ok) return "lease_lost";
    return failed.deadLettered ? "dead_letter" : "retried";
  }

  const envParsed = deps.parseConfiguredEnvMode(deps.configuredEnvMode, deps.nodeEnv);
  if (!envParsed.valid || envParsed.mode === "DISABLED") {
    const deferred = await deps.deferJob({
      jobId: job.id,
      workerId,
      leaseToken: job.leaseToken,
      fenceToken: job.fenceToken,
      reasonCode: jobMode === "live" ? "LIVE_AUTOMATION_PAUSED" : "INSTADM_MODE_DISABLED",
      reasonMessage: envParsed.valid
        ? "InstaDM operating mode is disabled; retaining job in queue."
        : "Invalid INSTADM_MODE configuration; retaining job in queue fail-closed.",
      delaySeconds: 300,
    });
    if (!deferred.ok) return "lease_lost";
    return jobMode === "live" ? "deferred_live_paused" : "deferred_paused";
  }

  const configuredProviderMode = deps.operatingModeToProviderModeStrict(envParsed.mode);
  if (!configuredProviderMode || configuredProviderMode !== jobMode) {
    const failed = await deps.failJob({
      jobId: job.id,
      workerId,
      leaseToken: job.leaseToken,
      fenceToken: job.fenceToken,
      errorCode: "MODE_MISMATCH",
      errorMessage: `Inbound job provider_mode "${jobMode}" does not match configured mode "${configuredProviderMode ?? "none"}".`,
      retryable: false,
    });
    if (!failed.ok) return "lease_lost";
    return failed.deadLettered ? "dead_letter" : "retried";
  }

  let flagsRes: { flagsLoaded: boolean; flags: WebhookIngestionFlagsSnapshot };
  try {
    flagsRes = await deps.loadFlags();
  } catch {
    flagsRes = {
      flagsLoaded: false,
      flags: {
        instadmGlobalKillswitch: false,
        automationDispatchKillswitch: false,
        instagramWebhooksKillswitch: false,
        instadmSandboxEnabled: false,
        instagramAutomationEnabled: false,
        instagramWebhookIngestionEnabled: false,
      },
    };
  }

  if (!flagsRes.flagsLoaded) {
    const deferred = await deps.deferJob({
      jobId: job.id,
      workerId,
      leaseToken: job.leaseToken,
      fenceToken: job.fenceToken,
      reasonCode: "FLAGS_UNAVAILABLE",
      reasonMessage:
        "Feature flags unavailable; deferring job fail-closed without consuming retry attempt.",
      delaySeconds: 300,
    });
    return deferred.ok ? "deferred_paused" : "lease_lost";
  }

  if (
    flagsRes.flags.instadmGlobalKillswitch ||
    flagsRes.flags.instagramWebhooksKillswitch
  ) {
    const deferred = await deps.deferJob({
      jobId: job.id,
      workerId,
      leaseToken: job.leaseToken,
      fenceToken: job.fenceToken,
      reasonCode: "KILLSWITCH_ACTIVE",
      reasonMessage:
        "InstaDM inbound killswitch active; deferring job without consuming retry attempt.",
      delaySeconds: 300,
    });
    return deferred.ok ? "deferred_paused" : "lease_lost";
  }

  if (jobMode === "sandbox" && !flagsRes.flags.instadmSandboxEnabled) {
    const deferred = await deps.deferJob({
      jobId: job.id,
      workerId,
      leaseToken: job.leaseToken,
      fenceToken: job.fenceToken,
      reasonCode: "SANDBOX_DISABLED",
      reasonMessage:
        "Sandbox queue processing disabled by platform configuration; deferring without consuming retry attempt.",
      delaySeconds: 300,
    });
    return deferred.ok ? "deferred_paused" : "lease_lost";
  }

  if (
    jobMode === "live" &&
    (deps.automationPaused ||
      deps.liveAutomationEnabled !== true ||
      !flagsRes.flags.instagramAutomationEnabled ||
      flagsRes.flags.automationDispatchKillswitch)
  ) {
    const deferred = await deps.deferJob({
      jobId: job.id,
      workerId,
      leaseToken: job.leaseToken,
      fenceToken: job.fenceToken,
      reasonCode: "LIVE_AUTOMATION_PAUSED",
      reasonMessage:
        "Live automation processing remains paused; deferred without consuming retry attempt.",
      delaySeconds: 300,
    });
    return deferred.ok ? "deferred_live_paused" : "lease_lost";
  }

  try {
    // Revalidate workspace + connection state inside retry/failure boundary so
    // transient database outages trigger retryable backoff rather than false `ignored`.
    const resolved = await deps.resolveConnection({
      externalAccountId: job.externalAccountId || "",
      providerMode: jobMode,
      expectedWorkspaceId: job.workspaceId,
      expectedConnectionId: job.connectionId,
    });

    if (!resolved.eligible) {
      const ack = await deps.completeJob({
        jobId: job.id,
        workerId,
        leaseToken: job.leaseToken,
        fenceToken: job.fenceToken,
        eventStatus: "ignored",
        ignoreReason: resolved.reason,
      });
      return ack.ok ? "ignored" : "lease_lost";
    }

    const result = await consumer(job, {
      workerId,
      renewLease: async (extendSeconds = options?.leaseExtendSeconds ?? 60) => {
        const res = await deps.renewLease({
          jobId: job.id,
          workerId,
          leaseToken: job.leaseToken,
          fenceToken: job.fenceToken,
          extendSeconds,
        });
        return res.ok;
      },
    });

    const ack = await deps.completeJob({
      jobId: job.id,
      workerId,
      leaseToken: job.leaseToken,
      fenceToken: job.fenceToken,
      eventStatus: result.outcome,
      ignoreReason: result.outcome === "ignored" ? result.ignoreReason ?? null : null,
    });
    if (!ack.ok) return "lease_lost";
    return result.outcome;
  } catch (err) {
    const classified = deps.classifyQueueFailure(err);
    const deadLetter = deps.shouldDeadLetterOnFailure(
      job.attemptCount,
      job.maxAttempts,
      classified.retryable
    );
    const backoffSeconds = deadLetter
      ? undefined
      : deps.computeRetryBackoffSeconds({
          attemptCount: job.attemptCount,
          baseDelaySeconds: options?.baseRetryDelaySeconds ?? 15,
          retryAfterSeconds: classified.suggestedDelaySeconds,
        });

    const failed = await deps.failJob({
      jobId: job.id,
      workerId,
      leaseToken: job.leaseToken,
      fenceToken: job.fenceToken,
      errorCode: classified.code,
      errorMessage: classified.message,
      retryable: classified.retryable,
      backoffSeconds,
    });
    if (!failed.ok) return "lease_lost";
    return failed.deadLettered ? "dead_letter" : "retried";
  }
}

export async function processInboundQueueBatchCore(
  consumer: InboundJobConsumerHandler,
  deps: InboundBatchDeps,
  options: {
    workerId: string;
    providerMode?: WebhookProviderMode;
    batchSize?: number;
    leaseSeconds?: number;
    hostname?: string;
    baseRetryDelaySeconds?: number;
  }
): Promise<InboundBatchProcessResult> {
  const envParsed = deps.parseConfiguredEnvMode(deps.configuredEnvMode, deps.nodeEnv);
  if (!envParsed.valid || envParsed.mode === "DISABLED") {
    return {
      paused: true,
      pauseReason: envParsed.valid
        ? "InstaDM operating mode is disabled."
        : "Invalid INSTADM_MODE configuration; paused fail-closed.",
      claimed: 0,
      processed: 0,
      ignored: 0,
      retried: 0,
      deadLettered: 0,
      deferredLivePaused: 0,
      deferredPaused: 0,
    };
  }

  if (envParsed.mode === "SANDBOX" && deps.nodeEnv === "production") {
    return {
      paused: true,
      pauseReason: "Sandbox queue processing is forbidden in production.",
      claimed: 0,
      processed: 0,
      ignored: 0,
      retried: 0,
      deadLettered: 0,
      deferredLivePaused: 0,
      deferredPaused: 0,
    };
  }

  const configuredProviderMode = deps.operatingModeToProviderModeStrict(envParsed.mode);
  if (options.providerMode !== undefined) {
    const requested = deps.parseStrictProviderMode(options.providerMode);
    if (!requested || requested !== configuredProviderMode) {
      return {
        paused: true,
        pauseReason: `Requested queue mode "${String(options.providerMode)}" does not match configured mode "${configuredProviderMode}".`,
        claimed: 0,
        processed: 0,
        ignored: 0,
        retried: 0,
        deadLettered: 0,
        deferredLivePaused: 0,
        deferredPaused: 0,
      };
    }
  }

  const flagsRes = await deps.loadFlags();
  if (
    !flagsRes.flagsLoaded ||
    flagsRes.flags.instadmGlobalKillswitch ||
    flagsRes.flags.instagramWebhooksKillswitch
  ) {
    return {
      paused: true,
      pauseReason: flagsRes.flagsLoaded
        ? "Inbound queue consumption paused by killswitch."
        : "Feature flags unavailable; paused fail-closed.",
      claimed: 0,
      processed: 0,
      ignored: 0,
      retried: 0,
      deadLettered: 0,
      deferredLivePaused: 0,
      deferredPaused: 0,
    };
  }

  if (configuredProviderMode === "sandbox" && !flagsRes.flags.instadmSandboxEnabled) {
    return {
      paused: true,
      pauseReason: "Sandbox queue processing disabled by platform configuration.",
      claimed: 0,
      processed: 0,
      ignored: 0,
      retried: 0,
      deadLettered: 0,
      deferredLivePaused: 0,
      deferredPaused: 0,
    };
  }

  if (
    configuredProviderMode === "live" &&
    (deps.automationPaused ||
      deps.liveAutomationEnabled !== true ||
      !flagsRes.flags.instagramAutomationEnabled ||
      flagsRes.flags.automationDispatchKillswitch)
  ) {
    return {
      paused: true,
      pauseReason: "Live automation processing is paused; live queue jobs retained untouched.",
      claimed: 0,
      processed: 0,
      ignored: 0,
      retried: 0,
      deadLettered: 0,
      deferredLivePaused: 0,
      deferredPaused: 0,
    };
  }

  const jobs = await deps.claimJobs({
    workerId: options.workerId,
    providerMode: configuredProviderMode,
    batchSize: options.batchSize ?? 10,
    leaseSeconds: options.leaseSeconds ?? 60,
    hostname: options.hostname,
  });

  let processed = 0;
  let ignored = 0;
  let retried = 0;
  let deadLettered = 0;
  let deferredLivePaused = 0;
  let deferredPaused = 0;

  for (const job of jobs) {
    const outcome = await executeLeasedInboundJobCore(
      job,
      options.workerId,
      consumer,
      deps,
      {
        baseRetryDelaySeconds: options.baseRetryDelaySeconds,
        leaseExtendSeconds: options.leaseSeconds,
      }
    );
    if (outcome === "processed") processed += 1;
    else if (outcome === "ignored") ignored += 1;
    else if (outcome === "retried") retried += 1;
    else if (outcome === "dead_letter") deadLettered += 1;
    else if (outcome === "deferred_live_paused") {
      deferredLivePaused += 1;
      deferredPaused += 1;
    } else if (outcome === "deferred_paused") {
      deferredPaused += 1;
    }
  }

  return {
    paused: false,
    pauseReason: null,
    claimed: jobs.length,
    processed,
    ignored,
    retried,
    deadLettered,
    deferredLivePaused,
    deferredPaused,
  };
}
