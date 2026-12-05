import { RouteAccessError } from "./guard";

/** Count bytes as they arrive, including requests without Content-Length. */
export async function readBoundedText(request: Request, maxBytes: number): Promise<string> {
  const tooLarge = () => new RouteAccessError(413, "REQUEST_TOO_LARGE", "The request is too large.");
  if (Number(request.headers.get("content-length")) > maxBytes) throw tooLarge();
  const reader = request.body?.getReader();
  if (!reader) return "";
  const decoder = new TextDecoder();
  const parts: string[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return parts.join("") + decoder.decode();
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        throw tooLarge();
      }
      parts.push(decoder.decode(value, { stream: true }));
    }
  } finally {
    reader.releaseLock();
  }
}

export async function readBoundedJson(
  request: Request,
  maxBytes: number,
  invalidMessage = "Invalid request body.",
): Promise<Record<string, unknown>> {
  const raw = await readBoundedText(request, maxBytes);
  try {
    const parsed: unknown = JSON.parse(raw || "{}");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("Expected JSON object");
    }
    return parsed as Record<string, unknown>;
  } catch {
    throw new RouteAccessError(400, "VALIDATION_ERROR", invalidMessage);
  }
}
