import { BIO_TEMPLATES, type BioTemplateId } from "@/lib/design-tokens";
import { Check } from "lucide-react";
import { TemplateThumbnail } from "./template-thumbnail";

export function TemplatePicker({ value, onChange }: { value: BioTemplateId; onChange: (id: BioTemplateId) => void }) {
  return (
    <fieldset>
      <legend className="sr-only">Portfolio template</legend>
      <div className="grid gap-3 sm:grid-cols-3">
        {BIO_TEMPLATES.map((template) => (
          <label key={template.id} className="relative block cursor-pointer">
            <input type="radio" name="portfolio-template" value={template.id} checked={value === template.id} onChange={() => onChange(template.id)} className="peer sr-only" />
            <span className="block h-full overflow-hidden rounded-lg border-2 border-[#e5dcd1] bg-white peer-checked:border-[#382e3c] peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-[#863318]">
              <TemplateThumbnail template={template} />
              <span className="block px-3 py-2 text-left text-sm font-bold text-[#211b29]">{template.name}</span>
            </span>
            {value === template.id && <span className="absolute right-2 top-2 grid h-6 w-6 place-items-center rounded-full border border-white bg-[#281f2c] text-white"><Check size={15} aria-hidden="true" /></span>}
          </label>
        ))}
      </div>
    </fieldset>
  );
}
