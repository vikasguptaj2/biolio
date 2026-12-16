import { NextResponse } from "next/server";
import { handleRouteError, requireAuthenticatedCreator } from "@/lib/server/http/guard";
import { getCreatorSecuritySummary } from "@/lib/server/instadm/mfa";
import { createClient } from "@/lib/supabase/server";

export async function GET() {
  try {
    const creator = await requireAuthenticatedCreator({ allowMfaPending: true });
    const supabase = await createClient();
    const [factorsRes, aalRes, security] = await Promise.all([
      supabase.auth.mfa.listFactors(),
      supabase.auth.mfa.getAuthenticatorAssuranceLevel(),
      getCreatorSecuritySummary(creator.user.id),
    ]);

    const providers = Array.isArray(creator.user.app_metadata?.providers)
      ? creator.user.app_metadata.providers
      : [creator.user.app_metadata?.provider].filter(Boolean);

    const allFactors = factorsRes.data?.all || [];
    const verifiedFactors = allFactors
      .filter((f) => f.status === "verified")
      .map((f) => ({
        id: f.id,
        friendlyName: f.friendly_name || "Authenticator App",
        factorType: f.factor_type,
        createdAt: f.created_at,
      }));
    const unverifiedFactors = allFactors
      .filter((f) => f.status !== "verified")
      .map((f) => ({
        id: f.id,
        friendlyName: f.friendly_name || "Authenticator App",
        factorType: f.factor_type,
        createdAt: f.created_at,
      }));

    return NextResponse.json(
      {
        mfaState: creator.mfaState,
        mfaRequired: creator.mfaRequired,
        currentLevel: aalRes.data?.currentLevel ?? null,
        nextLevel: aalRes.data?.nextLevel ?? null,
        verifiedFactors,
        unverifiedFactors,
        hasPasswordLogin: providers.includes("email"),
        hasGoogleLogin: providers.includes("google"),
        security,
      },
      { headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
