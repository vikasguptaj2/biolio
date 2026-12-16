import { NextRequest } from "next/server";
import { readBoundedText } from "@/lib/server/http/bounded-body";
import { RouteAccessError } from "@/lib/server/http/guard";

export async function readSignedRequestParam(request: NextRequest): Promise<string> {
  const contentType = (request.headers.get("content-type") || "").toLowerCase();

  if (contentType.includes("multipart/form-data")) {
    const contentLength = Number(request.headers.get("content-length") || "0");
    if (contentLength > 32_768) {
      throw new RouteAccessError(413, "REQUEST_TOO_LARGE", "Signed request payload is too large.");
    }
    const form = await request.formData();
    const raw = form.get("signed_request");
    if (typeof raw === "string" && raw.trim()) {
      return raw.trim();
    }
    throw new RouteAccessError(400, "INVALID_SIGNED_REQUEST", "signed_request field is required.");
  }

  const rawBody = await readBoundedText(request, 32_768);
  if (contentType.includes("application/json")) {
    try {
      const parsed = JSON.parse(rawBody || "{}") as Record<string, unknown>;
      if (typeof parsed.signed_request === "string" && parsed.signed_request.trim()) {
        return parsed.signed_request.trim();
      }
    } catch {
      throw new RouteAccessError(400, "INVALID_SIGNED_REQUEST", "Malformed JSON payload.");
    }
  } else {
    const params = new URLSearchParams(rawBody);
    const val = params.get("signed_request");
    if (val && val.trim()) {
      return val.trim();
    }
  }

  throw new RouteAccessError(400, "INVALID_SIGNED_REQUEST", "signed_request parameter is required.");
}
