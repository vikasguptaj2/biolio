const managedImage = /^\/api\/media\/assets\/([\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12})$/i;

export function managedArticleImageId(value: unknown): string | null {
  return typeof value === "string" ? value.match(managedImage)?.[1].toLowerCase() || null : null;
}

export function articleImageIds(document: unknown): string[] {
  const ids = new Set<string>();
  const nodes: unknown[] = [document];
  while (nodes.length) {
    const node = nodes.pop();
    if (!node || typeof node !== "object" || Array.isArray(node)) continue;
    const item = node as { type?: string; attrs?: { src?: unknown }; content?: unknown[] };
    const id = item.type === "image" ? managedArticleImageId(item.attrs?.src) : null;
    if (id) ids.add(id);
    if (Array.isArray(item.content)) for (const child of item.content) nodes.push(child);
  }
  return Array.from(ids);
}

export function articleImageSource(input: unknown): string | null {
  if (typeof input !== "string" || input.length > 2048) return null;
  if (managedArticleImageId(input)) return input;
  try {
    const url = new URL(input);
    return url.protocol === "https:" && !url.username && !url.password &&
      url.hostname === "res.cloudinary.com" && url.pathname.includes("/image/upload/") ? url.href : null;
  } catch {
    return null;
  }
}
