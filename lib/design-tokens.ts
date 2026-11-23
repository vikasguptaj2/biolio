/**
 * Biolio Atelier Edition Design System Tokens & Brand Configurations
 * Rooted in the Atelier Concept 03 Editorial aesthetic:
 * Ink (#211B29), Tangerine (#F36B3F), Warm Paper (#FFFDF8), Canvas (#F4EFE7), Lilac (#C9B5F4), Emerald (#277A67)
 */

export const BRAND = {
  name: "Biolio",
  tagline: "Your whole world. One little link.",
  domain: "biolio.site",
  colors: {
    ink: "#211b29",
    ink2: "#3a3040",
    muted: "#7c727e",
    paper: "#fffdf8",
    canvas: "#f4efe7",
    warm: "#fff9f2",
    line: "#e5dcd1",
    line2: "#eee6dc",
    orange: "#f36b3f",
    orange2: "#ff946f",
    soft: "#fce8df",
    lilac: "#c9b5f4",
    lilac2: "#f0eafa",
    green: "#277a67",
    greenbg: "#e4f1eb",
    yellow: "#997027",
    yellowbg: "#f8efd9",
  },
  fonts: {
    editorial: "'Playfair Display', serif",
    display: "'Manrope', sans-serif",
    body: "'DM Sans', sans-serif",
  },
} as const;

export type BioTemplateId = "sunday-studio" | "tokyo-cyber" | "brutalist-raw";

export const DEFAULT_BIO_TEMPLATE_ID: BioTemplateId = "sunday-studio";

export interface BiolioTemplateConfig {
  id: BioTemplateId;
  name: string;
  description: string;
  category: string;
  minTier: "free";
  previewImage: string;
  tokens: {
    bg: string;
    surface: string;
    ink: string;
    accent: string;
    fontDisplay: string;
    fontBody: string;
  };
  theme: {
    bg: string;
    cardBg: string;
    text: string;
    mutedText: string;
    accent: string;
    buttonBg: string;
    buttonText: string;
    border: string;
    fontHeading: string;
    fontBody: string;
    avatarRadius: string;
    cardRadius: string;
  };
}

const fonts = {
  editorial: "var(--font-editorial), Georgia, serif",
  display: "var(--font-display), Arial, sans-serif",
  body: "var(--font-body), Arial, sans-serif",
};

type TemplateDefinition = Pick<BiolioTemplateConfig, "id" | "name" | "category" | "description"> & {
  theme: Omit<BiolioTemplateConfig["theme"], "fontBody" | "buttonBg">;
};

function defineTemplate({ theme, ...details }: TemplateDefinition): BiolioTemplateConfig {
  return {
    ...details,
    minTier: "free",
    previewImage: `/templates/${details.id}.webp`,
    theme: { ...theme, buttonBg: theme.accent, fontBody: fonts.body },
    tokens: {
      bg: theme.bg, surface: theme.cardBg, ink: theme.text, accent: theme.accent,
      fontDisplay: theme.fontHeading, fontBody: fonts.body,
    },
  };
}

export const BIO_TEMPLATES = [
  defineTemplate({
    id: "sunday-studio",
    name: "Sunday Studio",
    category: "Editorial portfolio",
    description: "A quiet split cover, serif headlines and generous space for photographs, case studies and essays.",
    theme: {
      bg: "#F8F5EE", cardBg: "#FFFDFA", text: "#242822", mutedText: "#525D52",
      accent: "#265542", buttonText: "#FFFFFF", border: "#D2D7CB",
      fontHeading: fonts.editorial, avatarRadius: "50%", cardRadius: "3px",
    },
  }),
  defineTemplate({
    id: "tokyo-cyber",
    name: "Night Signal",
    category: "Music & motion",
    description: "A stage-poster layout with oversized type, a midnight backdrop and lime accents for releases, shows and reels.",
    theme: {
      bg: "#121221", cardBg: "#202033", text: "#F4F2FF", mutedText: "#C2BDD1",
      accent: "#CBF765", buttonText: "#141522", border: "#47445C",
      fontHeading: fonts.display, avatarRadius: "8px", cardRadius: "4px",
    },
  }),
  defineTemplate({
    id: "brutalist-raw",
    name: "Sticker Club",
    category: "Art & illustration",
    description: "A bright paper collage with photo prints, offset edges and raspberry accents for sketches, crafts and visual experiments.",
    theme: {
      bg: "#FFF3CB", cardBg: "#FFFCF4", text: "#321E3B", mutedText: "#665367",
      accent: "#952B59", buttonText: "#FFFFFF", border: "#593C57",
      fontHeading: fonts.display, avatarRadius: "28%", cardRadius: "16px",
    },
  }),
];

const currentTemplates = new Map<string, BiolioTemplateConfig>(
  BIO_TEMPLATES.map((template) => [template.id, template]),
);

// Published snapshots keep their original template IDs. Map their look on read.
const legacyIds = new Map<string, BioTemplateId>([
  ["studio-hours", "tokyo-cyber"], ["obsidian-noir", "tokyo-cyber"],
  ["electric-indigo", "tokyo-cyber"], ["velvet-night", "tokyo-cyber"],
  ["soft-focus", "brutalist-raw"], ["sunset-amber", "brutalist-raw"],
  ["terracotta-warmth", "brutalist-raw"],
]);

export function resolveBioTemplate(id: unknown): BiolioTemplateConfig {
  const key = typeof id === "string" ? id : "";
  return currentTemplates.get(legacyIds.get(key) ?? key) ?? BIO_TEMPLATES[0];
}
