import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { BioTemplateRenderer } from "@/components/bio/template-renderers";
import { BIO_TEMPLATES, type BioTemplateId } from "@/lib/design-tokens";

const demos = {
  "sunday-studio": {
    name: "Mara Ellis", handle: "maraellis", initials: "ME", profession: "Architectural photographer",
    location: "Copenhagen", tagline: "Buildings, in their quieter moments.",
    project: "Between façades", format: "Architectural study",
    note: "I waited until the plaza emptied to photograph the space between the two walls. By then the shadow had become the subject.",
  },
  "tokyo-cyber": {
    name: "Rae Park", handle: "raepark", initials: "RP", profession: "Live music photographer",
    location: "Seoul", tagline: "Pictures from the last set.",
    project: "After the soundcheck", format: "Live photography",
    note: "From the side of the booth you can see the hands on the controls and the crowd behind them. That was the whole brief for this series.",
  },
  "brutalist-raw": {
    name: "Kit Lane", handle: "kitlane", initials: "KL", profession: "Collage illustrator",
    location: "Bristol", tagline: "A pair of scissors and a drawer full of scraps.",
    project: "Offcuts", format: "Studio sketchbook",
    note: "The colours came from paint left over at the end of a workshop. I kept the scraps, cut them into shapes and built a little paper world.",
  },
} satisfies Record<BioTemplateId, Record<string, string>>;

export const instant = false;

type PreviewProps = { params: Promise<{ templateId: string }> };

export function generateStaticParams() {
  return BIO_TEMPLATES.map(({ id }) => ({ templateId: id }));
}

async function getPreview(params: PreviewProps["params"]) {
  const { templateId } = await params;
  const template = BIO_TEMPLATES.find(({ id }) => id === templateId);
  if (!template) notFound();
  return template;
}

export async function generateMetadata({ params }: PreviewProps): Promise<Metadata> {
  const template = await getPreview(params);
  return { title: `${template.name} template preview | Biolio`, description: template.description };
}

export default async function TemplatePreview({ params }: PreviewProps) {
  const template = await getPreview(params);
  const demo = demos[template.id];
  const previewPath = `/templates/${template.id}`;
  return (
    <>
      <nav aria-label="Template preview" className="flex flex-wrap items-center justify-between gap-2 border-b border-black/10 bg-white px-4 py-2 text-sm text-[#211b29] sm:px-8">
        <Link href="/templates" className="inline-flex min-h-11 items-center gap-2 font-semibold"><ArrowLeft size={16} aria-hidden="true" /> Templates</Link>
        <span className="font-semibold">{template.name} preview</span>
        <Link href={`/signup?template=${template.id}`} className="inline-flex min-h-11 items-center rounded-full bg-[#211b29] px-4 font-semibold text-white">Use template</Link>
      </nav>
      <BioTemplateRenderer
        template={template} displayName={demo.name} handle={demo.handle} homeHref={previewPath}
        initials={demo.initials} category={demo.profession} location={demo.location}
        tagline={demo.tagline} shortBio="" avatarUrl={null} coverUrl={null}
        heroMedia={{ source: template.previewImage, title: demo.project, isVideo: false }}
        hasVisibleWork workAnchor="#featured-work" contactIsVisible={false} showBranding
        navigation={[{ key: "featured_work", id: "featured-work", label: "Selected project" }]}
      >
        <section id="featured-work" aria-labelledby="project-title" className="grid scroll-mt-5 gap-5 border-t border-current/20 py-12 sm:grid-cols-2 sm:py-16">
          <div>
            <p className="mb-2 text-sm" style={{ color: template.theme.mutedText }}>{demo.format}</p>
            <h2 id="project-title" className="text-4xl font-bold" style={{ fontFamily: template.theme.fontHeading }}>{demo.project}</h2>
          </div>
          <p className="max-w-prose self-center text-lg leading-8">{demo.note}</p>
        </section>
      </BioTemplateRenderer>
    </>
  );
}
