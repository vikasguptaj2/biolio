import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { headers } from "next/headers";
import Link from "next/link";
import { ArrowLeft, Clock, Calendar } from "lucide-react";
import { publicSiteOrigin, resolvePublicBio } from "@/lib/server/bio/public";
import Image from "next/image";
import { after } from "next/server";
import { resolveBioTemplate } from "@/lib/design-tokens";
import { normalizePortfolioImageUrl } from "@/lib/portfolio-image";
import { safeJsonLd } from "@/lib/seo-jsonld";
import { recordAnalyticsEvent } from "@/lib/server/analytics/record";
import { LegacyMarkdownContent, TiptapContent } from "@/components/blog/tiptap-content";

export const instant = false;

interface PageProps {
  params: Promise<{ handle: string; slug: string }>;
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
    const { handle, slug } = await params;
    const cleanHandle = handle.trim().toLowerCase();
    const cleanSlug = slug.trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9_-]{2,29}$/.test(cleanHandle)) return { title: "Article not found | Biolio", robots: { index: false, follow: false } };
    const publicBio = await resolvePublicBio(cleanHandle, "/blog/" + encodeURIComponent(cleanSlug));
    const snapshot = publicBio?.status === "ok" ? publicBio.snapshot : undefined;
    const post = snapshot?.blog_posts?.find((item) => item.slug.toLowerCase() === cleanSlug);
    if (!snapshot || !post) return { title: "Article not found | Biolio", robots: { index: false, follow: false } };
    const creator = snapshot.profile || {};
    const creatorName = creator.display_name || snapshot.display_name || cleanHandle;
    const title = post.seo_title || post.title + " — " + creatorName;
    const description = post.seo_description || post.excerpt || "An article by " + creatorName + ".";
    const canIndex = creator.allow_indexing ?? publicBio?.allow_indexing ?? true;
    const themeConfig = creator.theme_config || {};
    const rawImage = normalizePortfolioImageUrl(post.cover_url) || normalizePortfolioImageUrl(creator.cover_url || themeConfig.cover_url) ||
      normalizePortfolioImageUrl(creator.avatar_url || themeConfig.avatar_url);
    const origin = publicSiteOrigin();
    const imageUrl = rawImage ? new URL(rawImage, origin).href : null;
    return {
      title,
      description,
      alternates: { canonical: origin + "/" + cleanHandle + "/blog/" + encodeURIComponent(post.slug) },
      robots: { index: canIndex, follow: canIndex },
      openGraph: {
        type: "article",
        url: origin + "/" + cleanHandle + "/blog/" + encodeURIComponent(post.slug),
        title,
        description,
        ...(imageUrl ? { images: [{ url: imageUrl }] } : {}),
      },
      twitter: {
        card: imageUrl ? "summary_large_image" : "summary",
        title,
        description,
        ...(imageUrl ? { images: [imageUrl] } : {}),
      },
    };
}

export default async function BlogPostPage({ params }: PageProps) {
  const { handle, slug } = await params;
  const cleanHandle = handle.trim().toLowerCase();
  const cleanSlug = slug.trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9_-]{2,29}$/.test(cleanHandle)) notFound();

  const publicBio = await resolvePublicBio(cleanHandle, "/blog/" + encodeURIComponent(cleanSlug));
  const snapshot = publicBio?.status === "ok" ? publicBio.snapshot : undefined;
  const post = snapshot?.blog_posts?.find((item) => item.slug.toLowerCase() === cleanSlug);
  if (!publicBio || !snapshot || !post) notFound();

  const creator = snapshot.profile || {};
  const creatorName = creator.display_name || snapshot.display_name || cleanHandle;
  const workspaceId = publicBio.workspace_id;
  if (workspaceId) {
    const headerList = await headers();
    after(() => recordAnalyticsEvent({
      workspaceId,
      bioProfileId: publicBio.bio_profile_id,
      blogPostId: post.id,
      eventType: "bio.blog_view",
      headers: headerList,
    }));
  }

  const { theme } = resolveBioTemplate(creator.template_id || snapshot.template_id);
  const hasTiptapContent = post.content_json && Object.keys(post.content_json).length > 0;
  const origin = publicSiteOrigin();
  const articleUrl = `${origin}/${cleanHandle}/blog/${encodeURIComponent(post.slug)}`;
  const themeConfig = creator.theme_config || {};
  const creatorAvatar = normalizePortfolioImageUrl(creator.avatar_url || themeConfig.avatar_url);
  const coverImage = normalizePortfolioImageUrl(post.cover_url);
  const jsonLd = safeJsonLd({
    "@context": "https://schema.org",
    "@type": "BlogPosting",
    headline: post.seo_title || post.title,
    description: post.seo_description || post.excerpt || undefined,
    url: articleUrl,
    datePublished: post.published_at || undefined,
    ...(coverImage ? { image: new URL(coverImage, origin).href } : {}),
    author: {
      "@type": "Person",
      name: creatorName,
      url: `${origin}/${cleanHandle}`,
    },
  });

  return (
    <div
      className="min-h-screen selection:bg-[#f36b3f] selection:text-white"
      style={{ backgroundColor: theme.bg, color: theme.text }}
    >
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLd }} />
      <article className="mx-auto max-w-2xl px-5 py-10 sm:px-6 sm:py-12 lg:px-8">
        <div className="mb-8">
          <Link
            href={"/" + cleanHandle}
            className="inline-flex min-h-11 items-center gap-2 text-xs font-bold transition-opacity hover:opacity-75"
            style={{ color: theme.accent }}
          >
            <ArrowLeft className="h-4 w-4" />
            Back to {creatorName}
          </Link>
        </div>

        <header className="mb-8 border-b pb-8" style={{ borderColor: theme.border }}>
          <div className="mb-4 flex flex-wrap items-center gap-3 text-xs font-semibold" style={{ color: theme.mutedText }}>
            <span className="inline-flex items-center gap-1"><Calendar className="h-3.5 w-3.5" />{post.published_at ? new Date(post.published_at).toLocaleDateString() : "Recent"}</span>
            <span aria-hidden="true">•</span>
            <span className="inline-flex items-center gap-1"><Clock className="h-3.5 w-3.5" />{post.reading_time_minutes || 3} min read</span>
            {post.category && <><span aria-hidden="true">•</span><span className="font-bold uppercase tracking-wider">{post.category}</span></>}
          </div>
          <h1
            className="mb-4 text-4xl font-bold leading-tight tracking-tight sm:text-5xl"
            style={{ fontFamily: theme.fontHeading }}
          >
            {post.title}
          </h1>
          {post.excerpt && <p className="text-base font-medium italic leading-relaxed sm:text-lg" style={{ color: theme.mutedText }}>{post.excerpt}</p>}
          <div className="mt-6 flex items-center gap-3">
            {creatorAvatar ? (
              <Image
                src={creatorAvatar}
                alt={creatorName}
                width={40}
                height={40}
                unoptimized
                className="h-10 w-10 object-cover shadow-xs"
                style={{ borderRadius: theme.avatarRadius, border: "1px solid " + theme.border }}
              />
            ) : (
              <div
                className="flex h-10 w-10 items-center justify-center text-sm font-bold shadow-xs"
                style={{ borderRadius: theme.avatarRadius, backgroundColor: theme.cardBg, color: theme.text, border: "1px solid " + theme.border }}
              >
                {creatorName.charAt(0) || "B"}
              </div>
            )}
            <div>
              <div className="text-xs font-bold">{creatorName}</div>
              <div className="text-[10px]" style={{ color: theme.mutedText }}>@{cleanHandle}</div>
            </div>
          </div>
        </header>

        {normalizePortfolioImageUrl(post.cover_url) && <Image src={normalizePortfolioImageUrl(post.cover_url)!} alt={post.title}
          width={1200} height={700} unoptimized className="mb-8 h-auto w-full rounded-xl object-cover" />}
        <div className="prose prose-sm max-w-none space-y-6 leading-relaxed sm:prose-base" style={{ fontFamily: theme.fontBody }}>
          {hasTiptapContent ? (
            <TiptapContent document={post.content_json} />
          ) : post.content_text ? (
            <LegacyMarkdownContent markdown={post.content_text} />
          ) : post.excerpt ? (
            <p className="text-sm leading-relaxed sm:text-base">{post.excerpt}</p>
          ) : (
            <p className="text-sm italic sm:text-base" style={{ color: theme.mutedText }}>No content available.</p>
          )}
        </div>

        <footer className="mt-16 flex flex-col items-center justify-between gap-4 border-t pt-8 sm:flex-row" style={{ borderColor: theme.border }}>
          <Link href={"/" + cleanHandle} className="inline-flex min-h-11 items-center gap-2 text-xs font-bold" style={{ color: theme.accent }}>
            <ArrowLeft className="h-4 w-4" />
            More work from {creatorName}
          </Link>
          <Link href="/" className="inline-flex min-h-11 items-center text-[10px] font-bold uppercase tracking-wider" style={{ color: theme.mutedText }}>
            Biolio
          </Link>
        </footer>
      </article>
    </div>
  );
}
