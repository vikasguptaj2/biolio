#!/usr/bin/env node
/**
 * Standalone CLI runner for the Biolio InstaDM worker loop.
 *
 * Delegates execution cleanly through the Next.js server worker endpoint
 * (`POST /api/jobs/instadm-worker`) authenticated via timing-safe `CRON_SECRET`
 * while handling SIGINT / SIGTERM graceful shutdown and `--once` / `--mode` flags.
 *
 * Usage:
 *   node workers/instadm/run-worker.mjs --mode=sandbox --once
 *   pnpm worker:instadm -- --mode=sandbox --poll-ms=3000
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildWorkerInstanceId,
  computeWorkerPollDelayMs,
  parseWorkerCliArgs,
} from "./runtime-core.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.resolve(__dirname, "..", "..");

function loadDotEnvIfNeeded() {
  if (process.env.CRON_SECRET) return;
  for (const filename of [".env.local", ".env"]) {
    const filePath = path.join(WEB_ROOT, filename);
    if (!fs.existsSync(filePath)) continue;
    const raw = fs.readFileSync(filePath, "utf8");
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eq = trimmed.indexOf("=");
      if (eq <= 0) continue;
      const key = trimmed.slice(0, eq).trim();
      if (process.env[key]) continue;
      const val = trimmed.slice(eq + 1).trim().replace(/^["']|["']$/g, "");
      process.env[key] = val;
    }
  }
}

loadDotEnvIfNeeded();

const options = parseWorkerCliArgs(process.argv.slice(2), process.env);
const cronSecret = (process.env.CRON_SECRET || "").trim();
if (!cronSecret) {
  console.error(
    "[instadm-worker] CRON_SECRET is required to authenticate worker ticks."
  );
  process.exit(1);
}

const workerId =
  options.workerId ||
  buildWorkerInstanceId({
    mode: options.mode,
    hostname: os.hostname(),
    pid: process.pid,
  });

const shutdownController = new AbortController();
let shutdownRequested = false;

function handleSignal(sig) {
  if (shutdownRequested) return;
  shutdownRequested = true;
  console.log(`[instadm-worker] Received ${sig}; stopping after active step...`);
  shutdownController.abort();
}

process.on("SIGINT", () => handleSignal("SIGINT"));
process.on("SIGTERM", () => handleSignal("SIGTERM"));

async function main() {
  let cycle = 0;

  while (!shutdownController.signal.aborted) {
    if (options.maxCycles !== null && cycle >= options.maxCycles) {
      break;
    }

    const endpoint = `${options.baseUrl}/api/jobs/instadm-worker`;
    let payload = null;
    let status = 0;

    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-cron-secret": cronSecret,
        },
        body: JSON.stringify({
          workerId,
          targetMode: options.mode,
          batchSize: options.batchSize,
          leaseSeconds: options.leaseSeconds,
          includeReclaim: cycle % options.reclaimEveryCycles === 0,
          includeScopeSync: cycle % options.reclaimEveryCycles === 0,
        }),
        signal: shutdownController.signal,
      });
      status = response.status;
      payload = await response.json().catch(() => null);
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") {
        break;
      }
      console.error(
        `[instadm-worker] Request failed: ${err instanceof Error ? err.message : String(err)}`
      );
      if (options.once) {
        process.exitCode = 1;
        break;
      }
      await new Promise((r) => setTimeout(r, options.pollMs));
      cycle += 1;
      continue;
    }

    cycle += 1;
    const report = payload && typeof payload === "object" ? payload.report : null;
    if (status === 409 || status === 403 || !report?.safety?.allowed) {
      const code =
        report?.safety?.code || payload?.error?.code || `HTTP_${status}`;
      console.log(`[instadm-worker] Halted safely by guard (${code}).`);
      if (options.once) {
        process.exitCode = status >= 400 && status !== 409 ? 1 : 0;
      }
      break;
    }

    console.log(
      `[instadm-worker] cycle=${cycle} mode=${options.mode} in=${report.inboundProcessed ?? 0} out_sent=${report.outbound?.sent ?? 0} out_await=${report.outbound?.awaitingResponse ?? 0} out_unknown=${report.outbound?.outcomeUnknown ?? 0}`
    );

    if (options.maxCycles !== null && cycle >= options.maxCycles) {
      break;
    }

    const claimedTotal = Math.max(
      Number(report.inboundClaimed || 0),
      Number(report.outbound?.claimed || 0)
    );
    const delay = computeWorkerPollDelayMs({
      claimedTotal,
      batchSize: options.batchSize,
      pollMs: options.pollMs,
    });
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, delay);
      shutdownController.signal.addEventListener(
        "abort",
        () => {
          clearTimeout(timer);
          resolve();
        },
        { once: true }
      );
    });
  }

  console.log("[instadm-worker] Exited cleanly.");
}

main().catch((err) => {
  console.error("[instadm-worker] Fatal error:", err);
  process.exit(1);
});
