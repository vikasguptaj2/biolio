import crypto from "node:crypto";
import { connection, NextResponse } from "next/server";
import { getSupabasePublicConfig } from "@/lib/supabase/keys";
import { createPublicClient } from "@/lib/supabase/public";

function computeSupabaseTargetInfo() {
  const { url, anonKey } = getSupabasePublicConfig();
  const normalizedUrl = url.trim().replace(/\/+$/, "");
  let isLocalTarget = false;
  try {
    const parsed = new URL(normalizedUrl);
    isLocalTarget = parsed.protocol === "http:" && (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost");
  } catch {
    isLocalTarget = false;
  }
  const targetFingerprint = crypto
    .createHash("sha256")
    .update(`${normalizedUrl}|${anonKey.slice(0, 24)}`)
    .digest("hex")
    .slice(0, 16);
  return { isLocalTarget, targetFingerprint };
}

/**
 * PRODUCTION READINESS PROBE (`GET /api/ready`)
 * Closes Finding: F-19
 *
 * Checks database connectivity using public readable catalog table (`bio_templates`).
 * Returns 200 with latencyMs and an opaque Supabase target fingerprint so local E2E
 * harnesses can verify the server targets the same isolated local database.
 */
export async function GET() {
  await connection();
  const start = Date.now();
  try {
    const targetInfo = computeSupabaseTargetInfo();
    const pub = createPublicClient();
    const { error } = await pub
      .from("bio_templates")
      .select("id")
      .limit(1);

    if (error) {
      return NextResponse.json(
        { status: "degraded", latencyMs: Date.now() - start, ...targetInfo },
        { status: 503, headers: { "Cache-Control": "no-store" } }
      );
    }

    return NextResponse.json(
      { status: "ready", latencyMs: Date.now() - start, ...targetInfo },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch {
    return NextResponse.json(
      { status: "unavailable", latencyMs: Date.now() - start },
      { status: 503, headers: { "Cache-Control": "no-store" } }
    );
  }
}
