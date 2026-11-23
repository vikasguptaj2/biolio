import { NextRequest, NextResponse } from "next/server";
import { createPublicClient } from "@/lib/supabase/public";

/**
 * HANDLE AVAILABILITY CHECK (`POST /api/bio/handle/check`)
 * Closes Audit Finding: B-16 (06_PUBLIC_LINKS_AND_ROUTING.md §1.2)
 *
 * Returns `{ status: 'available' | 'taken' | 'reserved' | 'invalid' }` without
 * revealing who owns a handle.
 */
const HANDLE_REGEX = /^[a-z0-9][a-z0-9_-]{2,29}$/;

export async function POST(request: NextRequest) {
  try {
    const rawBody = await request.text();
    if (rawBody.length > 2_048) {
      return NextResponse.json({ status: "invalid" }, { status: 413 });
    }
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
      return NextResponse.json({ status: "invalid" });
    }

    const pub = createPublicClient();

    const { data: reserved, error: reservedError } = await pub
      .from("reserved_handles")
      .select("handle")
      .eq("handle", rawHandle)
      .maybeSingle();
    if (reservedError) {
      return NextResponse.json({ status: "unavailable" }, { status: 503, headers: { "Cache-Control": "no-store" } });
    }

    if (reserved) {
      return NextResponse.json({ status: "reserved" });
    }

    const { data: existing, error: existingError } = await pub
      .from("bio_profiles")
      .select("handle")
      .eq("handle", rawHandle)
      .maybeSingle();
    if (existingError) {
      return NextResponse.json({ status: "unavailable" }, { status: 503, headers: { "Cache-Control": "no-store" } });
    }

    if (existing) {
      return NextResponse.json({ status: "taken" });
    }

    return NextResponse.json({ status: "available" });
  } catch {
    return NextResponse.json({ status: "invalid" }, { status: 500 });
  }
}

