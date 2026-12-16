import type {
  QueueFailureCategory,
  QueueFailureClassification,
} from "./types";

const MAX_BACKOFF_SECONDS = 3600;

interface ProviderErrorLike {
  kind?: string;
  code?: string;
  message?: string;
  retryAfterSeconds?: number | null;
  retryable?: boolean;
  outcomeUnknown?: boolean;
}

const TRANSIENT_ERROR_CODE_RE =
  /^(ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|40001|40P01|57P01|08006)$/i;
const PERMANENT_ERROR_CODE_RE =
  /^(VALIDATION_FAILED|INVALID_PAYLOAD|SCHEMA_ERROR|NOT_FOUND|CONNECTION_MODE_MISMATCH)$/i;

function sanitizeErrorMessage(raw: string): string {
  return raw
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer [REDACTED]")
    .replace(/IGAA[A-Za-z0-9_-]{12,}/g, "[TOKEN_REDACTED]")
    .replace(/EAA[A-Za-z0-9_-]{12,}/g, "[TOKEN_REDACTED]")
    .slice(0, 480);
}

/**
 * Classifies worker execution failures into explicit retry, permanent dead-letter,
 * or outcome-unknown non-retry decisions. Prevents infinite retries on permanent
 * 4xx/validation errors and prevents duplicate sends on `outcome_unknown`.
 */
export function classifyQueueFailure(err: unknown): QueueFailureClassification {
  if (err && typeof err === "object") {
    const rec = err as ProviderErrorLike;
    if (typeof rec.kind === "string") {
      const msg = sanitizeErrorMessage(rec.message || "Provider error.");
      const code = (rec.code || "PROVIDER_ERROR").slice(0, 80);

      switch (rec.kind) {
        case "rate_limit":
          return {
            category: "rate_limit",
            retryable: true,
            outcomeUnknown: false,
            code,
            message: msg,
            suggestedDelaySeconds:
              typeof rec.retryAfterSeconds === "number" &&
              rec.retryAfterSeconds > 0
                ? rec.retryAfterSeconds
                : 60,
          };
        case "transient":
          return {
            category: "transient",
            retryable: true,
            outcomeUnknown: false,
            code,
            message: msg,
            suggestedDelaySeconds: rec.retryAfterSeconds ?? null,
          };
        case "outcome_unknown":
          return {
            category: "outcome_unknown",
            retryable: false,
            outcomeUnknown: true,
            code,
            message: msg,
            suggestedDelaySeconds: null,
          };
        case "auth":
        case "permission":
        case "rejected":
        case "window_closed":
        case "private_reply_used":
        case "comment_ineligible":
        case "unsupported_account":
          return {
            category: rec.kind as QueueFailureCategory,
            retryable: false,
            outcomeUnknown: false,
            code,
            message: msg,
            suggestedDelaySeconds: null,
          };
      }
    }

    const codeProp =
      typeof rec.code === "string" ? rec.code.trim().slice(0, 80) : "";
    const msgProp = sanitizeErrorMessage(
      err instanceof Error
        ? err.message
        : typeof rec.message === "string"
          ? rec.message
          : "Queue job failed."
    );

    if (TRANSIENT_ERROR_CODE_RE.test(codeProp)) {
      return {
        category: "transient",
        retryable: true,
        outcomeUnknown: false,
        code: codeProp || "TRANSIENT_IO",
        message: msgProp,
        suggestedDelaySeconds: null,
      };
    }

    if (PERMANENT_ERROR_CODE_RE.test(codeProp)) {
      return {
        category: "permanent_validation",
        retryable: false,
        outcomeUnknown: false,
        code: codeProp || "PERMANENT_VALIDATION",
        message: msgProp,
        suggestedDelaySeconds: null,
      };
    }

    if (rec.retryable === false) {
      return {
        category: "permanent_validation",
        retryable: false,
        outcomeUnknown: Boolean(rec.outcomeUnknown),
        code: codeProp || "PERMANENT_FAILURE",
        message: msgProp,
        suggestedDelaySeconds: null,
      };
    }

    if (
      /timeout|timed out|socket hang up|fetch failed|deadlock|rate limit|temporar/i.test(
        msgProp
      )
    ) {
      return {
        category: "transient",
        retryable: true,
        outcomeUnknown: false,
        code: codeProp || "TRANSIENT_ERROR",
        message: msgProp,
        suggestedDelaySeconds: null,
      };
    }

    if (
      /invalid json|validation|malformed|constraint|syntax|typeerror/i.test(
        msgProp
      )
    ) {
      return {
        category: "permanent_validation",
        retryable: false,
        outcomeUnknown: false,
        code: codeProp || "PERMANENT_VALIDATION",
        message: msgProp,
        suggestedDelaySeconds: null,
      };
    }

    return {
      category: "unknown_transient",
      retryable: true,
      outcomeUnknown: false,
      code: codeProp || "WORKER_EXECUTION_ERROR",
      message: msgProp,
      suggestedDelaySeconds: null,
    };
  }

  return {
    category: "unknown_transient",
    retryable: true,
    outcomeUnknown: false,
    code: "WORKER_EXECUTION_ERROR",
    message: sanitizeErrorMessage(String(err || "Unknown queue error")),
    suggestedDelaySeconds: null,
  };
}

/**
 * Computes bounded exponential backoff with deterministic/testable jitter and
 * respects explicit Retry-After hints on 429 rate-limit responses.
 */
export function computeRetryBackoffSeconds(params: {
  attemptCount: number;
  baseDelaySeconds?: number;
  maxDelaySeconds?: number;
  retryAfterSeconds?: number | null;
  jitterRatio?: number;
  randomValue?: number;
}): number {
  const attempt = Math.max(1, Math.trunc(params.attemptCount));
  const base = Math.max(1, Math.trunc(params.baseDelaySeconds ?? 15));
  const cap = Math.min(
    Math.max(base, Math.trunc(params.maxDelaySeconds ?? MAX_BACKOFF_SECONDS)),
    86_400
  );

  const exponential = Math.min(cap, base * 2 ** (attempt - 1));
  const floor =
    typeof params.retryAfterSeconds === "number" &&
    Number.isFinite(params.retryAfterSeconds) &&
    params.retryAfterSeconds > 0
      ? Math.min(cap, Math.ceil(params.retryAfterSeconds))
      : exponential;

  const target = Math.max(exponential, floor);
  const jitterRatio = Math.min(Math.max(params.jitterRatio ?? 0.2, 0), 0.5);
  const rand =
    typeof params.randomValue === "number" && Number.isFinite(params.randomValue)
      ? Math.min(Math.max(params.randomValue, 0), 1)
      : Math.random();

  // Offset within [1 - jitterRatio, 1 + jitterRatio], clamped cleanly.
  const multiplier = 1 - jitterRatio + rand * 2 * jitterRatio;
  return Math.min(cap, Math.max(1, Math.round(target * multiplier)));
}

export function shouldDeadLetterOnFailure(
  attemptCount: number,
  maxAttempts: number,
  retryable: boolean
): boolean {
  if (!retryable) return true;
  return attemptCount >= Math.max(1, maxAttempts);
}
