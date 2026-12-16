import "server-only";
import { cookies } from "next/headers";
import type { NextResponse } from "next/server";

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export const INSTADM_WORKSPACE_COOKIE_NAME =
  process.env.NODE_ENV === "production"
    ? "__Host-biolio_instadm_ws"
    : "biolio_instadm_ws";

export async function readSelectedInstadmWorkspaceCookie(): Promise<{
  workspaceId: string | null;
  present: boolean;
}> {
  const store = await cookies();
  const raw =
    store.get(INSTADM_WORKSPACE_COOKIE_NAME)?.value ??
    (process.env.NODE_ENV !== "production"
      ? store.get("biolio_instadm_ws")?.value
      : undefined);

  if (!raw) {
    return { workspaceId: null, present: false };
  }

  const trimmed = raw.trim();
  if (!UUID_REGEX.test(trimmed)) {
    return { workspaceId: null, present: true };
  }
  return { workspaceId: trimmed.toLowerCase(), present: true };
}

export function setSelectedInstadmWorkspaceCookie(
  response: NextResponse,
  workspaceId: string
): void {
  response.cookies.set(INSTADM_WORKSPACE_COOKIE_NAME, workspaceId, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 30 * 24 * 60 * 60,
  });
}

export function clearSelectedInstadmWorkspaceCookie(response: NextResponse): void {
  response.cookies.delete(INSTADM_WORKSPACE_COOKIE_NAME);
  response.cookies.delete("biolio_instadm_ws");
}
