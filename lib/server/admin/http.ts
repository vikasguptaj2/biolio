import { NextResponse, type NextRequest } from "next/server";
import { AdminAuthError } from "@/lib/admin-auth";
import { RouteAccessError } from "@/lib/server/http/guard";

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

export function adminRpcErrorResponse(
  error: { code?: string | null; message?: string | null },
  errorCode: string,
  fallbackMessage: string,
  statusOverrides?: Partial<Record<string, number>>
) {
  const pgCode = error.code || "";
  const overrideStatus = pgCode ? statusOverrides?.[pgCode] : undefined;
  const status =
    overrideStatus ??
    (pgCode === "42501"
      ? 403
      : pgCode === "P0002"
        ? 404
        : pgCode === "23505" || pgCode === "23514"
          ? 409
          : pgCode === "22023" || pgCode === "0A000"
            ? 422
            : 500);

  const safeMessages: Record<string, string> = {
    "42501": "Your administrator role does not permit this operation.",
    P0002: "The target record could not be found.",
    "23505": "This record conflicts with an existing entry.",
    "23514": "This change violates current state constraints.",
  };

  console.error("[admin] rpc rejected", { errorCode, pgCode });
  return NextResponse.json(
    {
      error: {
        code: errorCode,
        message: safeMessages[pgCode] || fallbackMessage,
      },
    },
    { status, headers: { "Cache-Control": "no-store" } }
  );
}

export function adminErrorResponse(error: unknown) {
  if (error instanceof AdminAuthError) {
    return NextResponse.json({ error: { code: error.code, message: error.message } }, {
      status: error.status,
      headers: { "Cache-Control": "no-store" },
    });
  }
  if (error instanceof RouteAccessError) {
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
