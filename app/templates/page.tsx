import type { Metadata } from "next";
import { MarketingHeader } from "@/components/marketing/header";
import { MarketingFooter } from "@/components/marketing/footer";
import { TemplateCollection } from "@/components/marketing/template-collection";

export const metadata: Metadata = {
  title: "Creator website templates | Biolio",
  description: "Explore Sunday Studio, Night Signal and Sticker Club. Preview each portfolio and choose a design for your creator website.",
};

export default function TemplatesPage() {
  return (
    <div className="flex min-h-screen flex-col bg-[#fbf8f2] text-[#211b29]">
      <MarketingHeader />
      <main className="mx-auto w-full max-w-7xl flex-1 px-6 py-12 md:py-20 lg:px-12">
        <header className="mb-10 max-w-2xl sm:mb-14">
          <h1 className="font-editorial text-5xl leading-[1.04] tracking-tight sm:text-6xl">Choose your portfolio template</h1>
          <p className="mt-5 max-w-xl text-base leading-relaxed text-[#655b67]">Explore three ways to present your work. Open a demo to see how it feels, then make it yours. You can switch designs in your studio anytime.</p>
        </header>
        <TemplateCollection />
      </main>
      <MarketingFooter />
    </div>
  );
}
