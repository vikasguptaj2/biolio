import type { ComponentType, CSSProperties, ReactNode } from "react";
import Image from "next/image";
import Link from "next/link";
import { ArrowDown, ArrowUpRight, MapPin } from "lucide-react";
import type { BiolioTemplateConfig } from "@/lib/design-tokens";
import { PublicVideo } from "@/components/bio/public-video";
import styles from "./template-renderers.module.css";

export interface PublicTemplateMedia {
  source: string | null;
  isVideo: boolean;
  title?: string;
}

export interface PublicTemplateNavigationItem {
  key: string;
  id: string;
  label: string;
}

export interface BioTemplateRendererProps {
  template: BiolioTemplateConfig;
  displayName: string;
  handle: string;
  homeHref?: string;
  category: string;
  location: string;
  tagline: string;
  shortBio: string;
  avatarUrl: string | null;
  coverUrl: string | null;
  heroMedia: PublicTemplateMedia | null;
  initials: string;
  hasVisibleWork: boolean;
  workAnchor: string;
  contactIsVisible: boolean;
  showBranding: boolean;
  navigation: PublicTemplateNavigationItem[];
  children: ReactNode;
}

function CreatorName({ p }: { p: BioTemplateRendererProps }) {
  return <h1 id="creator-name" className={styles.name}>{p.displayName}</h1>;
}

function CreatorDetails({ p }: { p: BioTemplateRendererProps }) {
  return (
    <div className={styles.details}>
      {p.avatarUrl && <Image src={p.avatarUrl} alt="" width={64} height={64} unoptimized className={styles.avatar} />}
      <div className={styles.metadata}>
        {p.category && <span>{p.category}</span>}
        {p.location && <span><MapPin size={14} aria-hidden="true" />{p.location}</span>}
      </div>
    </div>
  );
}

function Introduction({ p }: { p: BioTemplateRendererProps }) {
  return (
    <>
      {p.tagline && <p className={styles.tagline}>{p.tagline}</p>}
      {p.shortBio && <p className={styles.shortBio}>{p.shortBio}</p>}
      {(p.hasVisibleWork || p.contactIsVisible) && (
        <div className={styles.actions}>
          {p.hasVisibleWork && <a className={styles.primary} href={p.workAnchor}>Explore my work <ArrowDown size={16} aria-hidden="true" /></a>}
          {p.contactIsVisible && <a className={styles.contact} href="#contact">Get in touch <ArrowUpRight size={16} aria-hidden="true" /></a>}
        </div>
      )}
    </>
  );
}

function HeroArtwork({ p }: { p: BioTemplateRendererProps }) {
  const source = p.coverUrl || p.heroMedia?.source;
  const isVideo = !p.coverUrl && Boolean(p.heroMedia?.isVideo);
  const title = p.coverUrl ? p.displayName + " cover" : p.heroMedia?.title || p.displayName + " portfolio";
  const { ink, surface, accent } = p.template.tokens;

  return (
    <div className={styles.artwork} data-video={isVideo || undefined}>
      {source && isVideo ? (
        <PublicVideo url={source} title={title} inkColor={ink} surfaceColor={surface} accentColor={accent} accentTextColor={p.template.theme.buttonText} />
      ) : source ? (
        <Image src={source} alt={title} width={1200} height={900} loading="eager" fetchPriority="high" unoptimized className={styles.cover} />
      ) : (
        <div className={styles.monogram} aria-hidden="true"><span>{p.initials}</span></div>
      )}
    </div>
  );
}

function LayoutFrame({ p, variant, hero }: { p: BioTemplateRendererProps; variant: string; hero: ReactNode }) {
  const { tokens, theme } = p.template;
  const palette = {
    "--bio-bg": p.template.tokens.bg,
    "--bio-ink": tokens.ink,
    "--bio-surface": tokens.surface,
    "--bio-accent": tokens.accent,
    "--bio-muted": theme.mutedText,
    "--bio-border": theme.border,
    "--bio-heading": tokens.fontDisplay,
    "--bio-body": tokens.fontBody,
    "--bio-button": theme.buttonBg,
    "--bio-button-text": theme.buttonText,
  } as CSSProperties;

  return (
    <div className={[styles.site, variant].join(" ")} style={palette}>
      <a href="#creator-main" className={styles.skip}>Skip to content</a>
      <header className={styles.top}>
        <Link href={p.homeHref ?? `/${p.handle}`} className={styles.signature} aria-label={p.displayName + " home"}>@{p.handle}</Link>
        {p.navigation.length > 0 && (
          <nav className={styles.navigation} aria-label="Creator website sections">
            {p.navigation.map((item) => <a key={item.key} href={'#' + item.id}>{item.label}</a>)}
          </nav>
        )}
      </header>
      <main id="creator-main" className={styles.main} tabIndex={-1}>
        <section className={styles.hero} aria-labelledby="creator-name">{hero}</section>
        <div className={styles.sections}>{p.children}</div>
      </main>
      <footer className={styles.footer}>
        <Link href={p.homeHref ?? `/${p.handle}`}>{p.displayName}</Link>
        {p.showBranding && <Link className={styles.brand} href="/">Built with Biolio <ArrowUpRight size={14} aria-hidden="true" /></Link>}
      </footer>
    </div>
  );
}

function SundayStudioRenderer(p: BioTemplateRendererProps) {
  return (
    <LayoutFrame p={p} variant={styles.sunday} hero={
      <>
        <div className={styles.copy}>
          <CreatorDetails p={p} />
          <CreatorName p={p} />
          <Introduction p={p} />
        </div>
        <HeroArtwork p={p} />
      </>
    } />
  );
}

function NightSignalRenderer(p: BioTemplateRendererProps) {
  return (
    <LayoutFrame p={p} variant={styles.night} hero={
      <>
        <div className={styles.masthead}>
          <CreatorDetails p={p} />
          <CreatorName p={p} />
        </div>
        <HeroArtwork p={p} />
        <div className={styles.copy}><Introduction p={p} /></div>
      </>
    } />
  );
}

function StickerClubRenderer(p: BioTemplateRendererProps) {
  return (
    <LayoutFrame p={p} variant={styles.sticker} hero={
      <>
        <CreatorName p={p} />
        <div className={styles.collage}><HeroArtwork p={p} /></div>
        <div className={styles.copy}>
          <CreatorDetails p={p} />
          <Introduction p={p} />
        </div>
      </>
    } />
  );
}

export const BIO_TEMPLATE_RENDERERS = {
  "sunday-studio": SundayStudioRenderer,
  "tokyo-cyber": NightSignalRenderer,
  "brutalist-raw": StickerClubRenderer,
} satisfies Record<string, ComponentType<BioTemplateRendererProps>>;

export function BioTemplateRenderer(props: BioTemplateRendererProps) {
  const id = props.template.id;
  const Renderer = Object.hasOwn(BIO_TEMPLATE_RENDERERS, id)
    ? BIO_TEMPLATE_RENDERERS[id as keyof typeof BIO_TEMPLATE_RENDERERS]
    : SundayStudioRenderer;
  return <Renderer {...props} />;
}
