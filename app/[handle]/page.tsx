import { Suspense, type ReactNode } from "react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { headers } from "next/headers";
import Link from "next/link";
import Image from "next/image";
import {
  ArrowDown,
  ArrowUpRight,
  BookOpen,
  BriefcaseBusiness,
} from "lucide-react";
import { createPublicClient } from "@/lib/supabase/public";
import { resolveBioTemplate } from "@/lib/design-tokens";
import { PublicContactForm } from "@/components/bio/public-contact-form";
import { PublicVideo } from "@/components/bio/public-video";
import { BioTemplateRenderer } from "@/components/bio/template-renderers";
import { normalizePublicHttpsUrl, parsePublicVideoLink } from "@/lib/video-links";
import { recordAnalyticsEvent } from "@/lib/server/analytics/record";

type SectionKey =
  | "links"
  | "featured_work"
  | "gallery"
  | "collaborations"
  | "blog"
  | "about"
  | "contact";

const DEFAULT_SECTION_ORDER: SectionKey[] = [
  "links",
  "featured_work",
  "gallery",
  "collaborations",
  "blog",
  "about",
  "contact",
];

interface PublicPageProps {
  params: Promise<{ handle: string }>;
}

interface SnapshotProfile {
  workspace_id?: string;
  handle?: string;
  display_name?: string;
  tagline?: string;
  short_bio?: string;
  about_story?: string;
  bio?: string;
  category?: string;
  location?: string;
  template_id?: string;
  seo_title?: string;
  seo_description?: string;
  allow_indexing?: boolean;
  theme_config?: Record<string, unknown>;
  section_order?: string[];
  sections_visibility?: Record<string, unknown>;
  show_biolio_branding?: boolean;
  contact_form_enabled?: boolean;
}

interface SnapshotGalleryItem {
  id?: string;
  media_url?: string;
  external_url?: string;
  media_type?: string;
  title?: string;
  caption?: string;
  category?: string;
  position?: number;
  is_featured?: boolean;
}

interface SnapshotBioPayload {
  workspace_id?: string;
  handle?: string;
  display_name?: string;
  tagline?: string;
  bio_text?: string;
  bio?: string;
  location?: string;
  template_id?: string;
  profile?: SnapshotProfile;
  links?: Array<{
    id?: string;
    opaque_token?: string;
    title: string;
    subtitle?: string;
    url: string;
    icon?: string;
    platform?: string;
    badge_text?: string;
    position?: number;
  }>;
  gallery?: SnapshotGalleryItem[];
  collaborations?: Array<{
    id?: string;
    brand_name: string;
    role_title?: string;
    campaign_title?: string;
    summary?: string;
    campaign_summary?: string;
    category?: string;
    collab_year?: string;
    case_study_url?: string;
    position?: number;
  }>;
  blog_posts?: Array<{
    id?: string;
    title: string;
    slug: string;
    category?: string;
    reading_time_minutes?: number;
    reading_minutes?: number;
    excerpt?: string;
    published_at?: string;
    content_json?: Record<string, unknown>;
    content_text?: string;
    sanitized_html?: string;
    seo_title?: string | null;
    seo_description?: string | null;
  }>;
}

interface PublicBioRpcResponse {
  status: string;
  handle?: string;
  workspace_id?: string;
  bio_profile_id?: string;
  version_number?: number;
  published_at?: string;
  allow_indexing?: boolean;
  snapshot?: SnapshotBioPayload;
}

async function getPublishedBio(handle: string): Promise<PublicBioRpcResponse | null> {
  const supabase = createPublicClient();
  const { data } = await (supabase.rpc as unknown as (
    fn: string,
    args: Record<string, unknown>,
  ) => Promise<{ data: PublicBioRpcResponse | null; error: unknown }>)("public_get_bio", { p_handle: handle });
  return data;
}

export async function generateMetadata({ params }: PublicPageProps): Promise<Metadata> {
  const { handle } = await params;
  const cleanHandle = handle.trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9_-]{1,29}$/.test(cleanHandle)) {
    return { title: "Creator website | Biolio", robots: { index: false, follow: false } };
  }

  const publicBio = await getPublishedBio(cleanHandle);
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
    normalizePublicHttpsUrl(themeConfig.cover_url) ||
    normalizePublicHttpsUrl(themeConfig.avatar_url) ||
    normalizePublicHttpsUrl(previewImage);
  const canIndex = Boolean(profile.allow_indexing);

  return {
    title,
    description,
    alternates: { canonical: "/" + cleanHandle },
    robots: { index: canIndex, follow: canIndex },
    openGraph: {
      type: "website",
      url: "https://biolio.site/" + cleanHandle,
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

function publicLinkHref(value: string): string | null {
  const trimmed = value.trim();
  if (/^mailto:[^\s]+$/i.test(trimmed) || /^tel:\+?[\d().\s-]+$/i.test(trimmed)) {
    return trimmed;
  }
  return normalizePublicHttpsUrl(trimmed);
}

function safeSectionOrder(value: unknown): SectionKey[] {
  if (!Array.isArray(value)) return DEFAULT_SECTION_ORDER;
  const allowed = new Set<string>(DEFAULT_SECTION_ORDER);
  const selected = value.filter(
    (item): item is SectionKey => typeof item === "string" && allowed.has(item),
  );
  return [...new Set([...selected, ...DEFAULT_SECTION_ORDER])];
}

function CreatorBioSkeleton() {
  return (
    <main className="min-h-screen animate-pulse bg-[#fffdf8] px-5 py-12 text-[#211b29]" aria-busy="true">
      <div className="mx-auto max-w-6xl space-y-16">
        <div className="h-8 w-36 bg-[#eee6dc]" />
        <div className="grid gap-10 md:grid-cols-2">
          <div className="space-y-5"><div className="h-20 w-3/4 bg-[#eee6dc]" /><div className="h-5 w-2/3 bg-[#eee6dc]" /><div className="h-24 w-full bg-[#eee6dc]" /></div>
          <div className="aspect-[4/3] bg-[#eee6dc]" />
        </div>
        <div className="h-72 bg-[#eee6dc]" />
      </div>
    </main>
  );
}

export default function CreatorPublicBioPage({
  params,
}: PublicPageProps) {
  return <Suspense fallback={<CreatorBioSkeleton />}><CreatorBioContent params={params} /></Suspense>;
}

async function CreatorBioContent({
  params,
}: PublicPageProps) {
  const { handle } = await params;
  const cleanHandle = handle.trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9_-]{1,29}$/.test(cleanHandle)) notFound();

  const publicBio = await getPublishedBio(cleanHandle);
  if (!publicBio || publicBio.status !== "ok" || !publicBio.snapshot) notFound();
  const snapshot = publicBio.snapshot;
  const snapshotProfile = snapshot.profile || {};
  const workspaceId = publicBio.workspace_id || snapshot.workspace_id || snapshotProfile.workspace_id;
  const displayName = snapshotProfile.display_name || snapshot.display_name || cleanHandle;
  const tagline = snapshotProfile.tagline || snapshot.tagline || "";
  const shortBio = snapshotProfile.short_bio || snapshot.bio_text || snapshot.bio || "";
  const aboutStory = snapshotProfile.about_story || snapshotProfile.bio || shortBio;
  const category = snapshotProfile.category || "Creator";
  const location = snapshotProfile.location || snapshot.location || "";
  const template = resolveBioTemplate(snapshotProfile.template_id || snapshot.template_id);
  const themeConfig = snapshotProfile.theme_config || {};
  const showBranding =
    typeof themeConfig.show_biolio_branding === "boolean"
      ? themeConfig.show_biolio_branding
      : snapshotProfile.show_biolio_branding ?? true;
  const contactEnabled = snapshotProfile.contact_form_enabled ?? true;
  const sectionVisibility = snapshotProfile.sections_visibility || {};
  const sectionOrder = safeSectionOrder(snapshotProfile.section_order);
  const enabled = (section: SectionKey) => sectionVisibility[section] !== false;
  const avatarUrl = normalizePublicHttpsUrl(typeof themeConfig.avatar_url === "string" ? themeConfig.avatar_url : "");
  const coverUrl = normalizePublicHttpsUrl(typeof themeConfig.cover_url === "string" ? themeConfig.cover_url : "");

  const links = (Array.isArray(snapshot.links) ? snapshot.links : [])
    .map((link) => ({
      ...link,
      href: link.opaque_token
        ? `/r/${encodeURIComponent(link.opaque_token)}`
        : publicLinkHref(link.url),
    }))
    .filter((link) => Boolean(link.href));

  const galleryItems = (Array.isArray(snapshot.gallery) ? snapshot.gallery : [])
    .map((item, index) => {
      const isVideo = item.media_type === "video_embed";
      const source = isVideo
        ? parsePublicVideoLink(item.external_url || item.media_url || "")?.canonicalUrl || null
        : normalizePublicHttpsUrl(item.external_url || item.media_url || "");
      return {
        ...item,
        id: item.id || `${item.position ?? index}`,
        source,
        isVideo,
      };
    })
    .filter((item) => Boolean(item.source));

  const featuredItem = enabled("featured_work")
    ? galleryItems.find((item) => item.is_featured) || null
    : null;
  const remainingGallery = enabled("gallery")
    ? featuredItem
      ? galleryItems.filter((item) => item.id !== featuredItem.id)
      : galleryItems
    : [];
  const collaborations = Array.isArray(snapshot.collaborations) ? snapshot.collaborations : [];
  const blogPosts = Array.isArray(snapshot.blog_posts) ? snapshot.blog_posts : [];
  const contactIsVisible = enabled("contact") && contactEnabled && Boolean(workspaceId);

  if (workspaceId) {
    const requestHeaders = await headers();
    recordAnalyticsEvent({
      workspaceId,
      bioProfileId: publicBio.bio_profile_id,
      eventType: "bio.page_view",
      headers: requestHeaders,
    }).catch(() => {});
  }

  const sectionItems: Partial<Record<SectionKey, { id: string; label: string }>> = {
    links: enabled("links") && links.length ? { id: "links", label: "Links" } : undefined,
    featured_work: featuredItem ? { id: "featured-work", label: "Featured work" } : undefined,
    gallery: remainingGallery.length ? { id: "portfolio", label: "Portfolio" } : undefined,
    collaborations: enabled("collaborations") && collaborations.length ? { id: "collaborations", label: "Collaborations" } : undefined,
    blog: enabled("blog") && blogPosts.length ? { id: "journal", label: "Journal" } : undefined,
    about: enabled("about") && aboutStory ? { id: "about", label: "About" } : undefined,
    contact: contactIsVisible ? { id: "contact", label: "Contact" } : undefined,
  };

  const renderSection = (key: SectionKey): ReactNode => {
    if (!enabled(key)) return null;

    if (key === "links" && links.length > 0) {
      return (
        <section id="links" key={key} className="scroll-mt-8 py-12 sm:py-16" aria-labelledby="links-heading">
          <div className="mb-7 flex items-end justify-between gap-6">
            <div>
              <h2 id="links-heading" className="font-display text-3xl font-extrabold tracking-tight sm:text-4xl">Find me around the web</h2>
              <p className="mt-2 max-w-xl text-sm leading-6 opacity-75">The places I share work, ideas and updates.</p>
            </div>
          </div>
          <ul className="border-y border-current/15">
            {links.map((link, index) => (
              <li key={link.id || `${link.title}-${index}`} className="border-b border-current/10 last:border-b-0">
                <a
                  href={link.href || undefined}
                  target={link.href?.startsWith("/") ? undefined : "_blank"}
                  rel={link.href?.startsWith("/") ? undefined : "noopener noreferrer"}
                  className="group flex min-h-16 items-center justify-between gap-6 py-4 focus-visible:outline-2 focus-visible:outline-offset-2"
                  style={{ color: template.tokens.ink }}
                >
                  <span>
                    <span className="block text-base font-bold">{link.title}</span>
                    {link.subtitle && <span className="mt-1 block text-sm opacity-70">{link.subtitle}</span>}
                  </span>
                  <span className="flex items-center gap-3 text-xs font-semibold opacity-70">
                    {link.platform || "Visit"}
                    <ArrowUpRight className="h-4 w-4 transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5" aria-hidden="true" />
                  </span>
                </a>
              </li>
            ))}
          </ul>
        </section>
      );
    }

    if (key === "featured_work" && featuredItem) {
      return (
        <section id="featured-work" key={key} className="scroll-mt-8 py-12 sm:py-16" aria-labelledby="featured-heading">
          <div className="mb-7 flex items-end justify-between gap-6">
            <div>
              <h2 id="featured-heading" className="font-display text-3xl font-extrabold tracking-tight sm:text-4xl">One piece I keep coming back to</h2>
              {featuredItem.category && <p className="mt-2 text-sm opacity-70">{featuredItem.category}</p>}
            </div>
            {remainingGallery.length > 0 && <a href="#portfolio" className="hidden items-center gap-2 text-sm font-bold sm:inline-flex">More work <ArrowDown className="h-4 w-4" aria-hidden="true" /></a>}
          </div>
          <article className="grid overflow-hidden md:grid-cols-[1.4fr_0.8fr]" style={{ backgroundColor: template.tokens.surface, borderRadius: template.theme.cardRadius }}>
            <div className="min-h-64 overflow-hidden">
              {featuredItem.isVideo ? (
                <PublicVideo url={featuredItem.source || ""} title={featuredItem.title || "Featured video"} inkColor={template.tokens.ink} surfaceColor={template.tokens.surface} accentColor={template.tokens.accent} accentTextColor={template.theme.buttonText} />
              ) : (
                <Image src={featuredItem.source || ""} alt={featuredItem.title || "Featured portfolio work"} width={1200} height={840} unoptimized className="h-full min-h-64 w-full object-cover" />
              )}
            </div>
            <div className="flex flex-col justify-center p-6 sm:p-9">
              <h3 className="font-display text-2xl font-extrabold tracking-tight sm:text-3xl">{featuredItem.title || "Selected work"}</h3>
              {featuredItem.caption && <p className="mt-4 text-sm leading-7 opacity-75">{featuredItem.caption}</p>}
              {featuredItem.category && <p className="mt-6 text-sm font-semibold" style={{ color: template.tokens.accent }}>{featuredItem.category}</p>}
            </div>
          </article>
        </section>
      );
    }

    if (key === "gallery" && remainingGallery.length > 0) {
      return (
        <section id="portfolio" key={key} className="scroll-mt-8 py-12 sm:py-16" aria-labelledby="portfolio-heading">
          <div className="mb-8 flex items-end justify-between gap-6">
            <div>
              <h2 id="portfolio-heading" className="font-display text-3xl font-extrabold tracking-tight sm:text-4xl">Selected work</h2>
              <p className="mt-2 text-sm leading-6 opacity-75">A few projects, images and films from my recent work.</p>
            </div>
            <span className="hidden text-sm opacity-65 sm:block">{remainingGallery.length} {remainingGallery.length === 1 ? "piece" : "pieces"}</span>
          </div>
          <div className="grid grid-cols-1 gap-x-5 gap-y-9 md:grid-cols-12">
            {remainingGallery.map((item, index) => {
              const spanClass = index % 3 === 1 ? "md:col-span-5" : index % 3 === 2 ? "md:col-span-7" : "md:col-span-6";
              return (
                <article key={item.id} className={`${spanClass} min-w-0`}>
                  <div className="overflow-hidden" style={{ backgroundColor: template.tokens.surface, borderRadius: template.theme.cardRadius }}>
                    {item.isVideo ? (
                      <PublicVideo url={item.source || ""} title={item.title || "Portfolio video"} inkColor={template.tokens.ink} surfaceColor={template.tokens.surface} accentColor={template.tokens.accent} accentTextColor={template.theme.buttonText} />
                    ) : (
                      <Image src={item.source || ""} alt={item.title || "Portfolio work"} width={900} height={650} unoptimized className="aspect-[4/3] w-full object-cover" />
                    )}
                  </div>
                  <div className="flex items-start justify-between gap-5 pt-4">
                    <div>
                      <h3 className="text-lg font-bold">{item.title || "Untitled work"}</h3>
                      {item.caption && <p className="mt-2 max-w-2xl text-sm leading-6 opacity-75">{item.caption}</p>}
                    </div>
                    {item.category && <span className="shrink-0 pt-1 text-sm opacity-65">{item.category}</span>}
                  </div>
                </article>
              );
            })}
          </div>
        </section>
      );
    }

    if (key === "collaborations" && collaborations.length > 0) {
      return (
        <section id="collaborations" key={key} className="scroll-mt-8 py-12 sm:py-16" aria-labelledby="collaborations-heading">
          <div className="mb-8 flex items-center gap-3">
            <BriefcaseBusiness className="h-5 w-5" style={{ color: template.tokens.accent }} aria-hidden="true" />
            <h2 id="collaborations-heading" className="font-display text-3xl font-extrabold tracking-tight sm:text-4xl">Good work, good people</h2>
          </div>
          <div className="grid gap-x-10 gap-y-8 sm:grid-cols-2">
            {collaborations.map((collaboration, index) => (
              <article key={collaboration.id || `${collaboration.brand_name}-${index}`} className="border-t border-current/15 pt-5">
                <div className="flex items-start justify-between gap-4">
                  <h3 className="text-xl font-extrabold">{collaboration.brand_name}</h3>
                  {collaboration.collab_year && <span className="text-sm opacity-65">{collaboration.collab_year}</span>}
                </div>
                {(collaboration.campaign_title || collaboration.role_title) && <p className="mt-2 text-sm font-semibold" style={{ color: template.tokens.accent }}>{collaboration.campaign_title || collaboration.role_title}</p>}
                {(collaboration.campaign_summary || collaboration.summary) && <p className="mt-3 text-sm leading-6 opacity-75">{collaboration.campaign_summary || collaboration.summary}</p>}
                {collaboration.case_study_url && publicLinkHref(collaboration.case_study_url) && (
                  <a href={publicLinkHref(collaboration.case_study_url) || undefined} target="_blank" rel="noopener noreferrer" className="mt-4 inline-flex items-center gap-2 text-sm font-bold underline underline-offset-4">View the project <ArrowUpRight className="h-4 w-4" aria-hidden="true" /></a>
                )}
              </article>
            ))}
          </div>
        </section>
      );
    }

    if (key === "blog" && blogPosts.length > 0) {
      return (
        <section id="journal" key={key} className="scroll-mt-8 py-12 sm:py-16" aria-labelledby="journal-heading">
          <div className="mb-7 flex items-center gap-3">
            <BookOpen className="h-5 w-5" style={{ color: template.tokens.accent }} aria-hidden="true" />
            <h2 id="journal-heading" className="font-display text-3xl font-extrabold tracking-tight sm:text-4xl">Notes from the studio</h2>
          </div>
          <div className="border-y border-current/15">
            {blogPosts.map((post) => (
              <article key={post.id || post.slug} className="border-b border-current/10 last:border-b-0">
                <Link href={`/${cleanHandle}/blog/${encodeURIComponent(post.slug)}`} className="group grid gap-3 py-5 sm:grid-cols-[1fr_auto] sm:items-center">
                  <div>
                    {post.category && <p className="mb-2 text-sm font-semibold" style={{ color: template.tokens.accent }}>{post.category}</p>}
                    <h3 className="font-display text-xl font-bold tracking-tight transition-colors group-hover:opacity-70 sm:text-2xl">{post.title}</h3>
                    {post.excerpt && <p className="mt-2 max-w-3xl text-sm leading-6 opacity-75">{post.excerpt}</p>}
                  </div>
                  <span className="flex items-center gap-3 text-sm opacity-65">
                    {post.reading_time_minutes || post.reading_minutes || 3} min read
                    <ArrowUpRight className="h-4 w-4" aria-hidden="true" />
                  </span>
                </Link>
              </article>
            ))}
          </div>
        </section>
      );
    }

    if (key === "about" && aboutStory) {
      return (
        <section id="about" key={key} className="scroll-mt-8 py-12 sm:py-16" aria-labelledby="about-heading">
          <div className="grid gap-6 md:grid-cols-[0.65fr_1.35fr] md:gap-12">
            <h2 id="about-heading" className="font-display text-3xl font-extrabold tracking-tight sm:text-4xl">A little about me</h2>
            <p className="max-w-3xl whitespace-pre-line text-lg leading-8 opacity-80">{aboutStory}</p>
          </div>
        </section>
      );
    }

    if (key === "contact" && contactIsVisible && workspaceId) {
      return (
        <section id="contact" key={key} className="scroll-mt-8 py-12 sm:py-16" aria-labelledby="contact-heading">
          <div className="grid gap-8 md:grid-cols-[0.7fr_1.3fr] md:gap-14">
            <div>
              <h2 id="contact-heading" className="font-display text-3xl font-extrabold tracking-tight sm:text-4xl">Have a good project in mind?</h2>
              <p className="mt-3 max-w-md text-sm leading-6 opacity-75">Send a note directly to {displayName}. You can reach out without creating an account.</p>
            </div>
            <PublicContactForm
              handle={cleanHandle}
              accentColor={template.tokens.accent}
              accentTextColor={template.theme.buttonText}
              surfaceColor={template.tokens.surface}
              inkColor={template.tokens.ink}
            />
          </div>
        </section>
      );
    }

    return null;
  };

  const orderedSections = [...sectionOrder, ...DEFAULT_SECTION_ORDER].filter(
    (key, index, all) => all.indexOf(key) === index,
  );
  const heroMedia = featuredItem || remainingGallery[0] || null;
  const hasVisibleWork = Boolean(featuredItem || remainingGallery.length);
  const initials = displayName.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]).join("").toUpperCase();
  const navigation = orderedSections
    .filter((key) => key !== "contact" || contactIsVisible)
    .map((key) => ({ key, ...sectionItems[key] }))
    .filter((item): item is { key: SectionKey; id: string; label: string } => Boolean(item.id && item.label));

  return (
    <BioTemplateRenderer
      template={template}
      displayName={displayName}
      handle={cleanHandle}
      category={category}
      location={location}
      tagline={tagline}
      shortBio={shortBio}
      avatarUrl={avatarUrl}
      coverUrl={coverUrl}
      heroMedia={heroMedia}
      initials={initials}
      hasVisibleWork={hasVisibleWork}
      workAnchor={featuredItem ? "#featured-work" : "#portfolio"}
      contactIsVisible={contactIsVisible}
      showBranding={showBranding}
      navigation={navigation}
    >
      {orderedSections.map((key) => renderSection(key))}
    </BioTemplateRenderer>
  );
}
