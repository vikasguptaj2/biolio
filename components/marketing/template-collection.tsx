import Link from "next/link";
import { ArrowUpRight } from "lucide-react";
import { BIO_TEMPLATES } from "@/lib/design-tokens";
import { TemplateThumbnail } from "@/components/bio/template-thumbnail";

export function TemplateCollection() {
  return (
    <div className="grid grid-cols-1 items-start gap-x-7 gap-y-12 md:grid-cols-3">
      {BIO_TEMPLATES.map((template) => (
        <article key={template.id} className="flex min-w-0 flex-col">
          <Link href={`/templates/${template.id}`} aria-label={`Preview ${template.name}`} className="block overflow-hidden rounded-md border border-[#ddd5cd] focus-visible:outline-2 focus-visible:outline-offset-4">
            <TemplateThumbnail template={template} />
          </Link>
          <h2 className="mt-5 font-editorial text-3xl leading-tight text-[#251d2a]">{template.name}</h2>
          <p className="mt-2 max-w-prose text-sm leading-relaxed text-[#655b67]">{template.description}</p>
          <div className="mt-4 flex flex-wrap items-center gap-x-6 gap-y-2 text-sm font-bold">
            <Link href={`/templates/${template.id}`} aria-label={`View ${template.name} demo`} className="inline-flex min-h-11 items-center gap-1 text-[#382e3c] underline underline-offset-4">
              View demo <ArrowUpRight size={15} aria-hidden="true" />
            </Link>
            <Link href={`/signup?template=${template.id}`} aria-label={`Use ${template.name}`} className="inline-flex min-h-11 items-center rounded-full bg-[#251d2a] px-5 text-white hover:bg-[#493e50]">
              Use template
            </Link>
          </div>
        </article>
      ))}
    </div>
  );
}
