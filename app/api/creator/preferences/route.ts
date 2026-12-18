import { NextRequest, NextResponse } from "next/server";
import {
  INSTADM_LOCALE_COOKIE,
  normalizeInstadmLocale,
  parseStrictInstadmLocaleInput,
} from "@/lib/instadm/i18n";
import { readBoundedJson } from "@/lib/server/http/bounded-body";
import {
  handleRouteError,
  requireAuthenticatedCreator,
  RouteAccessError,
  verifySameOrigin,
} from "@/lib/server/http/guard";
import { createAdminClient } from "@/lib/supabase/admin";

export async function GET() {
  try {
    const creator = await requireAuthenticatedCreator({ allowMfaPending: true });
    const locale = normalizeInstadmLocale(creator.profile.locale);
    return NextResponse.json(
      { ok: true, preferences: { locale } },
      { headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function PATCH(request: NextRequest) {
  try {
    verifySameOrigin(request);
    const creator = await requireAuthenticatedCreator();
    const body = await readBoundedJson(
      request,
      2_048,
      "Preferences payload must be a JSON object."
    );

    const parsedLocale = parseStrictInstadmLocaleInput(body.locale);
    if (!parsedLocale) {
      throw new RouteAccessError(
        400,
        "VALIDATION_FAILED",
        "Supported languages are English (en) and Spanish (es).",
        { locale: ["invalid_locale"] }
      );
    }

    const adminDb = createAdminClient();
    const { data, error } = await adminDb
      .from("user_profiles")
      .update({ locale: parsedLocale })
      .eq("id", creator.user.id)
      .select("locale")
      .single();

    if (error || !data) {
      throw new RouteAccessError(
        500,
        "PREFERENCES_UPDATE_FAILED",
        "Could not persist creator preferences."
      );
    }

    const response = NextResponse.json(
      {
        ok: true,
        preferences: {
          locale: normalizeInstadmLocale(data.locale),
        },
      },
      { headers: { "Cache-Control": "private, no-store" } }
    );

    const proto = (
      request.headers.get("x-forwarded-proto") ||
      request.nextUrl.protocol.replace(":", "")
    )
      .split(",")[0]
      .trim()
      .toLowerCase();
    const isHttps = proto === "https";

    response.cookies.set(INSTADM_LOCALE_COOKIE, parsedLocale, {
      httpOnly: false,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production" && isHttps,
      path: "/",
      maxAge: 365 * 24 * 60 * 60,
    });

    return response;
  } catch (error) {
    return handleRouteError(error);
  }
}
