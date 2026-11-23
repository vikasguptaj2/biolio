import type { MetadataRoute } from "next";
import { connection } from "next/server";
import { createPublicClient } from "@/lib/supabase/public";

interface PublicHandleRow {
  handle: string;
  last_modified: string | null;
  blog_slugs: string[] | null;
}

const STATIC_ROUTES = [
  "/",
  "/bio",
  "/pricing",
  "/templates",
  "/faq",
  "/contact",
  "/privacy",
  "/terms",
  "/refunds",
];

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  await connection();
  const supabase = createPublicClient();
  const { data, error } = await (supabase.rpc as unknown as (
    fn: string,
    args?: Record<string, unknown>,
  ) => Promise<{ data: PublicHandleRow[] | null; error: unknown }>)("public_list_bio_handles");

  const entries: MetadataRoute.Sitemap = STATIC_ROUTES.map((path) => ({
    url: new URL(path, "https://biolio.site").toString(),
    changeFrequency: path === "/" ? "weekly" : "monthly",
    priority: path === "/" ? 1 : 0.6,
  }));

  if (error || !Array.isArray(data)) return entries;

  for (const row of data) {
    if (!/^[a-z0-9][a-z0-9_-]{1,29}$/.test(row.handle)) continue;
    const lastModified = row.last_modified ? new Date(row.last_modified) : undefined;
    entries.push({
      url: new URL("/" + row.handle, "https://biolio.site").toString(),
      lastModified: lastModified && Number.isFinite(lastModified.getTime()) ? lastModified : undefined,
      changeFrequency: "weekly",
      priority: 0.8,
    });
    for (const slug of row.blog_slugs || []) {
      if (!/^[a-z0-9][a-z0-9-]{0,79}$/.test(slug)) continue;
      entries.push({
        url: new URL("/" + row.handle + "/blog/" + encodeURIComponent(slug), "https://biolio.site").toString(),
        lastModified: lastModified && Number.isFinite(lastModified.getTime()) ? lastModified : undefined,
        changeFrequency: "monthly",
        priority: 0.6,
      });
    }
  }
  return entries;
}
