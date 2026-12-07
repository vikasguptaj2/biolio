import type { Metadata } from "next";
import { after } from "next/server";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { PortfolioSite } from "@/components/bio/portfolio-site";
import { publicSiteOrigin, resolvePublicBio } from "@/lib/server/bio/public";
import { normalizePortfolioImageUrl } from "@/lib/portfolio-image";
import { safeJsonLd } from "@/lib/seo-jsonld";
import { recordAnalyticsEvent } from "@/lib/server/analytics/record";

export const instant = false;

interface PublicPageProps {
  params: Promise<{ handle: string }>;
}

export async function generateMetadata({ params }: PublicPageProps): Promise<Metadata> {
  const { handle } = await params;
  const cleanHandle = handle.trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9_-]{2,29}$/.test(cleanHandle)) {
    return { title: "Creator website | Biolio", robots: { index: false, follow: false } };
  }

  const publicBio = await resolvePublicBio(cleanHandle);
  if (!publicBio || publicBio.status !== "ok" || !publicBio.snapshot) {
    return { title: "Creator website | Biolio", robots: { index: false, follow: false } };
  }

  const payload = publicBio.snapshot;
  const creator = payload.profile || {};
  const profile = {
    display_name: creator.display_name || payload.display_name || cleanHandle,
    seo_title: creator.seo_title,
    seo_description: creator.seo_description,
    allow_indexing: creator.allow_indexing ?? publicBio.allow_indexing ?? true,
    is_published: true,
    moderation_state: "normal",
  };
  const displayName = creator.display_name || payload.display_name || profile.display_name || cleanHandle;
  const title = profile.seo_title || `${displayName} — Creator website`;
  const description = profile.seo_description || creator.short_bio || payload.bio_text || `Explore the work, stories and links from ${displayName}.`;
  const themeConfig = creator.theme_config || {};
  const gallery = Array.isArray(payload.gallery) ? payload.gallery : [];
  const visibility = creator.sections_visibility || {};
  const featuredPreview = visibility.featured_work !== false
    ? gallery.find((item) => item.is_featured && item.media_type !== "video_embed")
    : undefined;
  const galleryPreview = visibility.gallery !== false
    ? gallery.find((item) => item.media_type !== "video_embed")
    : undefined;
  const previewImage = (featuredPreview || galleryPreview)?.external_url;
  const imageUrl =
    normalizePortfolioImageUrl(creator.cover_url || themeConfig.cover_url) ||
    normalizePortfolioImageUrl(creator.avatar_url || themeConfig.avatar_url) ||
    normalizePortfolioImageUrl(previewImage);
  const origin = publicSiteOrigin();
  const socialImage = imageUrl ? new URL(imageUrl, origin).href : null;
  const canIndex = Boolean(profile.allow_indexing);

  return {
    title,
    description,
    alternates: { canonical: origin + "/" + cleanHandle },
    robots: { index: canIndex, follow: canIndex },
    openGraph: {
      type: "website",
      url: origin + "/" + cleanHandle,
      title,
      description,
      ...(socialImage ? { images: [{ url: socialImage }] } : {}),
    },
    twitter: {
      card: imageUrl ? "summary_large_image" : "summary",
      title,
      description,
      ...(socialImage ? { images: [socialImage] } : {}),
    },
  };
}

export default async function CreatorPublicBioPage({
  params,
}: PublicPageProps) {
  const { handle } = await params;
  const cleanHandle = handle.trim().toLowerCase();
  const bio = await resolvePublicBio(cleanHandle);
  if (!bio) notFound();
  if (bio.workspace_id) {
    const requestHeaders = await headers();
    const workspaceId = bio.workspace_id;
    after(() => recordAnalyticsEvent({ workspaceId, bioProfileId: bio.bio_profile_id, eventType: "bio.page_view", headers: requestHeaders }));
  }
  const creator = bio.snapshot.profile || {};
  const displayName = creator.display_name || bio.snapshot.display_name || cleanHandle;
  const origin = publicSiteOrigin();
  const profileUrl = `${origin}/${cleanHandle}`;
  const avatarPath = normalizePortfolioImageUrl(creator.avatar_url || creator.theme_config?.avatar_url);
  const coverPath = normalizePortfolioImageUrl(creator.cover_url || creator.theme_config?.cover_url);
  const heroImage = avatarPath || coverPath ? new URL(avatarPath || coverPath!, origin).href : undefined;
  const jsonLd = safeJsonLd({
    "@context": "https://schema.org",
    "@type": "ProfilePage",
    url: profileUrl,
    mainEntity: {
      "@type": "Person",
      name: displayName,
      alternateName: `@${cleanHandle}`,
      description: creator.short_bio || bio.snapshot.bio_text || creator.tagline || undefined,
      url: profileUrl,
      ...(heroImage ? { image: heroImage } : {}),
    },
  });

  return (
    <>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLd }} />
      <PortfolioSite snapshot={bio.snapshot} handle={cleanHandle} />
    </>
  );
}
