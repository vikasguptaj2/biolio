import { NextResponse, type NextRequest } from "next/server";
import { verifySameOrigin, handleRouteError } from "@/lib/server/http/guard";
import { creatorRedirect } from "@/lib/server/auth/redirect";
import { createClient } from "@/lib/supabase/server";

export async function POST(request: NextRequest) {
  try { verifySameOrigin(request); } catch (error) { return handleRouteError(error); }
  const supabase = await createClient();
  const { error } = await supabase.auth.signOut({ scope: "local" });
  if (error) return new NextResponse("Sign-out could not be completed. Please retry.", {status: 503, headers: {"Cache-Control":"no-store"}});
  return creatorRedirect("/signin");
}
