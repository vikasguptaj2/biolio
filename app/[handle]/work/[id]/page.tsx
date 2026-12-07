import type { Metadata } from "next";
import { notFound } from "next/navigation";
import Link from "next/link";
import Image from "next/image";
import { ArrowLeft } from "lucide-react";
import { PublicVideo } from "@/components/bio/public-video";
import { publicSiteOrigin, resolvePublicBio } from "@/lib/server/bio/public";
import { resolveBioTemplate } from "@/lib/design-tokens";
import { normalizePortfolioImageUrl } from "@/lib/portfolio-image";
import { safeJsonLd } from "@/lib/seo-jsonld";
import { parsePublicVideoLink } from "@/lib/video-links";

export const instant = false;

interface WorkProps { params: Promise<{ handle: string; id: string }> }

async function loadProject(params: WorkProps["params"]) {
  const { handle, id } = await params;
  if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id)) notFound();
  const path = "/work/" + id;
  const bio = await resolvePublicBio(handle.toLowerCase(), path);
  const project = bio?.snapshot.gallery?.find(item => item.id === id);
  if (!bio || !project) notFound();
  const creator = bio.snapshot.profile || {};
  const name = creator.display_name || bio.snapshot.display_name || bio.handle;
  const image = project.media_type !== "video_embed" ? normalizePortfolioImageUrl(project.external_url || project.media_url) : null;
  const video = project.media_type === "video_embed" ? parsePublicVideoLink(project.external_url || project.media_url)?.canonicalUrl : null;
  if (!image && !video) notFound();
  return { bio, creator, name, project, image, video, path: "/" + bio.handle + path };
}

export async function generateMetadata({ params }: WorkProps): Promise<Metadata> {
  const { bio, creator, name, project, image, path } = await loadProject(params);
  const title = (project.title || "Selected work") + " — " + name;
  const description = project.caption || "A portfolio project by " + name + ".";
  const canonical = new URL(path, publicSiteOrigin()).href;
  const images = image ? [new URL(image, canonical).href] : [];
  const index = creator.allow_indexing ?? bio.allow_indexing ?? true;
  return { title, description, alternates: { canonical }, robots: { index, follow: index },
    openGraph: { type: "website", url: canonical, title, description, images },
    twitter: { card: image ? "summary_large_image" : "summary", title, description, images } };
}

export default async function ProjectPage({ params }: WorkProps) {
  const { bio, creator, name, project, image, video, path } = await loadProject(params);
  const { tokens, theme } = resolveBioTemplate(creator.template_id || bio.snapshot.template_id);
  const origin = publicSiteOrigin();
  const canonicalUrl = new URL(path, origin).href;
  const jsonLd = safeJsonLd({
    "@context": "https://schema.org",
    "@type": "CreativeWork",
    name: project.title || "Selected work",
    description: project.caption || undefined,
    url: canonicalUrl,
    ...(image ? { image: new URL(image, origin).href } : {}),
    creator: {
      "@type": "Person",
      name,
      url: `${origin}/${bio.handle}`,
    },
  });
  return (
    <main className="min-h-screen px-5 py-8 sm:px-10 sm:py-14" style={{ backgroundColor: tokens.bg, color: tokens.ink, fontFamily: tokens.fontBody }}>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLd }} />
      <article className="mx-auto max-w-5xl">
        <Link href={"/" + bio.handle} className="mb-12 inline-flex min-h-11 items-center gap-2 text-sm font-semibold underline underline-offset-4">
          <ArrowLeft size={16} aria-hidden="true" />{name}
        </Link>
        <header className="mb-7 space-y-3">
          {project.category && <p className="text-sm font-semibold" style={{ color: theme.mutedText }}>{project.category}</p>}
          <h1 className="text-4xl font-bold tracking-tight sm:text-6xl" style={{ fontFamily: tokens.fontDisplay }}>{project.title || "Selected work"}</h1>
        </header>
        {image && <Image src={image} alt={project.alt_text || project.title || "Portfolio project"} width={1440} height={960} unoptimized className="max-h-[80svh] w-full object-contain" style={{ backgroundColor: tokens.surface, borderRadius: theme.cardRadius }} />}
        {video && <PublicVideo url={video} title={project.title || "Portfolio video"} inkColor={tokens.ink} surfaceColor={tokens.surface} accentColor={tokens.accent} accentTextColor={theme.buttonText} />}
        {project.caption && <p className="mt-7 max-w-3xl whitespace-pre-line text-lg leading-8">{project.caption}</p>}
      </article>
    </main>
  );
}
