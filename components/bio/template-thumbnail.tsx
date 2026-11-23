import type { CSSProperties } from "react";
import Image from "next/image";
import type { BiolioTemplateConfig, BioTemplateId } from "@/lib/design-tokens";
import styles from "./template-thumbnail.module.css";

const examples: Record<BioTemplateId, { name: string; category: string }> = {
  "sunday-studio": { name: "Mara Ellis", category: "Architecture photography" },
  "tokyo-cyber": { name: "Rae Park", category: "Live music photography" },
  "brutalist-raw": { name: "Kit Lane", category: "Collage illustration" },
};

interface ThumbnailProps {
  template: BiolioTemplateConfig;
  creator?: { name: string; category: string; image: string | null; handle: string };
}

export function TemplateThumbnail({ template, creator }: ThumbnailProps) {
  const sample = examples[template.id];
  const name = creator ? creator.name || creator.handle || "Your name" : sample.name;
  const category = creator ? creator.category : sample.category;
  const handle = creator ? creator.handle : sample.name.toLowerCase().replace(/\s/g, "");
  const image = creator ? creator.image : template.previewImage;
  const palette = {
    "--paper": template.theme.bg,
    "--ink": template.theme.text,
    "--accent": template.theme.accent,
    "--surface": template.theme.cardBg,
    "--heading": template.tokens.fontDisplay,
  } as CSSProperties;

  return (
    <span className={styles.canvas} style={palette} data-template={template.id} aria-hidden="true">
      <span className={styles.header}>@{handle || "creator"}</span>
      <span className={styles.name}>{name}</span>
      {category && <span className={styles.category}>{category}</span>}
      <span className={styles.image}>
        {image ? (
          <Image src={image} alt="" fill unoptimized sizes="(max-width: 700px) 88vw, 420px" className="object-cover" />
        ) : (
          <span>{name.trim().slice(0, 1)}</span>
        )}
      </span>
    </span>
  );
}
