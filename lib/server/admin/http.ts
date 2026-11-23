import { NextResponse, type NextRequest } from "next/server";
import { AdminAuthError } from "@/lib/admin-auth";

export class AdminRequestError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = "AdminRequestError";
  }
}

export async function readAdminJson(request: NextRequest, maxBytes = 32_768): Promise<Record<string, unknown>> {
  const reader = request.body?.getReader();
  if (!reader) return {};
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) throw new AdminRequestError("Request is too large.", 413);
    chunks.push(value);
  }
  let parsed: unknown;
  try {
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    parsed = JSON.parse(new TextDecoder().decode(bytes) || "{}");
  } catch {
    throw new AdminRequestError("Invalid JSON request body.", 400);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new AdminRequestError("Invalid JSON request body.", 400);
  }
  return parsed as Record<string, unknown>;
}

export function adminErrorResponse(error: unknown) {
  if (error instanceof AdminAuthError) {
    return NextResponse.json({ error: { code: error.code, message: error.message } }, {
      status: error.status,
      headers: { "Cache-Control": "no-store" },
    });
  }
  if (error instanceof AdminRequestError) {
    return NextResponse.json({ error: { code: "INVALID_REQUEST", message: error.message } }, {
      status: error.status,
      headers: { "Cache-Control": "no-store" },
    });
  }
  return NextResponse.json({ error: { code: "ADMIN_OPERATION_FAILED", message: "Administrative operation failed." } }, {
    status: 500,
    headers: { "Cache-Control": "no-store" },
  });
}
