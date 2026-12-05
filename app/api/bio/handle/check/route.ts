import { NextRequest, NextResponse } from "next/server";
import { readBoundedText } from "@/lib/server/http/bounded-body";
import { RouteAccessError } from "@/lib/server/http/guard";
import { createPublicClient } from "@/lib/supabase/public";

/**
 * HANDLE AVAILABILITY CHECK (`POST /api/bio/handle/check`)
 * Closes Audit Finding: B-16 (06_PUBLIC_LINKS_AND_ROUTING.md §1.2)
 *
 * Returns `{ status: 'available' | 'taken' | 'reserved' | 'invalid' }` without
 * revealing who owns a handle.
 */
const HANDLE_REGEX = /^[a-z0-9][a-z0-9_-]{2,29}$/;
const NO_STORE = { "Cache-Control": "no-store" } as const;

export async function POST(request: NextRequest) {
  try {
    const rawBody = await readBoundedText(request, 2_048);
    let body: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(rawBody || "{}");
      body = parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? parsed as Record<string, unknown>
        : {};
    } catch {
      body = {};
    }
    const rawHandle = String(body.handle || "")
      .trim()
      .toLowerCase();

    if (!HANDLE_REGEX.test(rawHandle)) {
      return NextResponse.json({ status: "invalid" }, { headers: NO_STORE });
    }

    const pub = createPublicClient();

    const { data, error } = await pub.rpc("check_creator_handle", { p_handle: rawHandle });
    if (error || !["available", "reserved", "taken", "invalid"].includes(data || "")) {
      return NextResponse.json({ status: "unavailable" }, { status: 503, headers: NO_STORE });
    }
    return NextResponse.json({ status: data }, { headers: NO_STORE });
  } catch (error) {
    if (error instanceof RouteAccessError && error.status === 413) {
      return NextResponse.json({ status: "invalid" }, { status: 413, headers: NO_STORE });
    }
    return NextResponse.json({ status: "unavailable" }, { status: 503, headers: NO_STORE });
  }
}

