import type { SnapshotBioPayload } from "./portfolio-site";
import type { StudioDraft, StudioResponse } from "./studio-model";

export function previewSnapshot(draft: StudioDraft, data: StudioResponse, mediaUrl: (id?: string | null) => string | undefined): SnapshotBioPayload {
  const p = data.profile;
  return {
    profile: {
      display_name: draft.displayName, category: draft.category, location: draft.location, tagline: draft.tagline, short_bio: draft.shortBio,
      about_story: draft.aboutStory, template_id: draft.templateId, section_order: draft.sectionOrder,
      sections_visibility: draft.sectionsVisibility, contact_form_enabled: p.contact_form_enabled, show_biolio_branding: draft.showBiolioBranding,
      avatar_url: mediaUrl(draft.avatarMediaId) || (draft.avatarMediaId && draft.avatarMediaId === p.avatar_media_id ? p.avatar_url : null),
      cover_url: mediaUrl(draft.coverMediaId) || (draft.coverMediaId && draft.coverMediaId === p.cover_media_id ? p.cover_url : null),
    },
    links: draft.links.filter(row => row.is_visible),
    gallery: draft.gallery.filter(row => row.status === "published"),
    collaborations: draft.collaborations.filter(row => row.status === "published").map(row => ({ ...row, logo_url: row.logo_media_id ? mediaUrl(row.logo_media_id) || row.logo_url : null })),
    blog_posts: data.blogPosts.filter(post => post.status === "published").map(post => ({ ...post, cover_url: mediaUrl(post.cover_media_id) || post.cover_url })),
  };
}
