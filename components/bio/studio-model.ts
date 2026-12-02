import { resolveBioTemplate, type BioTemplateId } from "@/lib/design-tokens";
import type { SnapshotBioPayload } from "./portfolio-site";

export const sectionNames = {
  links: "Social links", featured_work: "Featured work", gallery: "Portfolio",
  collaborations: "Collaborations", blog: "Journal", about: "About", contact: "Business inquiries",
};
type Section = keyof typeof sectionNames;
export type DraftRow = { id?: string; clientKey: string };
export type StudioLink = DraftRow & { title: string; url: string; is_visible: boolean; platform?: string | null; icon?: string };
export type ItemStatus = "published" | "draft" | "archived" | "soft_hidden";
export type StudioWork = DraftRow & { status: ItemStatus; title: string; caption: string; category: string; external_url: string; media_type: "image" | "video_embed"; media_asset_id?: string | null; is_featured: boolean };
export type StudioCollab = DraftRow & { status: ItemStatus; brand_name: string; campaign_title: string; campaign_summary: string; collab_year: string; case_study_url: string; logo_media_id?: string | null; logo_url?: string | null };
export type StudioPost = NonNullable<SnapshotBioPayload["blog_posts"]>[number] & { status: string };
type Metric = { platform: string; label: string; value: string };
type StudioProfile = NonNullable<SnapshotBioPayload["profile"]> & {
  draft_version: number; published_draft_version: number | null; avatar_media_id?: string | null; cover_media_id?: string | null;
  creator_metrics?: Metric[];
};

export type StudioResponse = {
  workspace: { name: string; slug: string }; entitlements: { canRemoveBranding: boolean };
  profile: StudioProfile; publicUrl: string | null; liveBlogSlugs: string[];
  links: StudioLink[]; gallery: StudioWork[]; collaborations: StudioCollab[]; blogPosts: StudioPost[];
  inquiries: { id: string; sender_name: string; sender_email: string; budget_range?: string; message: string }[];
};

export type StudioDraft = {
  displayName: string; tagline: string; shortBio: string; aboutStory: string; category: string; location: string;
  templateId: BioTemplateId; showBiolioBranding: boolean; avatarMediaId: string | null; coverMediaId: string | null;
  sectionsVisibility: Record<string, boolean>; sectionOrder: Section[]; creatorMetrics: Metric[];
  allowIndexing: boolean; seoTitle: string; seoDescription: string;
  links: StudioLink[]; gallery: StudioWork[]; collaborations: StudioCollab[];
};

export function initializeDraft(data: StudioResponse): StudioDraft {
  const p = data.profile;
  const sections = Object.keys(sectionNames) as Section[];
  const ordered = (p.section_order || []).filter((key): key is Section => Object.hasOwn(sectionNames, key));
  const keyRows = <T extends {id?: string}>(items: T[]) => items.map(item => ({ ...item, clientKey: item.id || crypto.randomUUID() }));
  return {
    displayName: p.display_name || data.workspace.name, tagline: p.tagline || "", shortBio: p.short_bio || "", aboutStory: p.about_story || "",
    category: p.category || "", location: p.location || "", templateId: resolveBioTemplate(p.template_id).id,
    showBiolioBranding: p.theme_config?.show_biolio_branding !== false, avatarMediaId: p.avatar_media_id || null, coverMediaId: p.cover_media_id || null,
    sectionsVisibility: Object.fromEntries(sections.map(key => [key, p.sections_visibility?.[key] !== false])), sectionOrder: [...new Set([...ordered, ...sections])],
    creatorMetrics: p.creator_metrics || [], allowIndexing: p.allow_indexing !== false, seoTitle: p.seo_title || "", seoDescription: p.seo_description || "",
    links: keyRows(data.links), gallery: keyRows(data.gallery), collaborations: keyRows(data.collaborations),
  };
}
