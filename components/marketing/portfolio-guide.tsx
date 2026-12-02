import type { ReactNode } from "react";
import Link from "next/link";
import { MarketingHeader } from "./header";
import { MarketingFooter } from "./footer";

export function PortfolioGuide({title,intro,children}:{title:string;intro:string;children:ReactNode}) {
  return <div className="min-h-screen bg-[#fbf8f1]"><MarketingHeader /><main className="mx-auto max-w-4xl px-6 py-12 md:py-20">
    <h1 className="font-editorial text-5xl leading-tight tracking-tight md:text-7xl">{title}</h1><p className="mt-5 max-w-2xl text-lg leading-relaxed text-[#615563]">{intro}</p>
    <div className="my-9 divide-y divide-[#d9cfc5] border-y border-[#d9cfc5]">{children}</div>
    <div className="flex flex-wrap items-center gap-6"><Link className="rounded-full bg-[#28222a] px-6 py-3 font-semibold text-white" href="/signup">Create your portfolio</Link><Link href="/templates" className="font-semibold underline underline-offset-4">Explore the templates</Link></div>
  </main><MarketingFooter /></div>;
}
export function GuideSection({title,children}:{title:string;children:ReactNode}) {
  return <section className="grid gap-2 py-6 sm:grid-cols-[1fr_1.6fr] sm:gap-7"><h2 className="font-editorial text-2xl">{title}</h2><p className="leading-relaxed text-[#645965]">{children}</p></section>;
}
