import Image from "next/image";
import Link from "next/link";
import { ArrowUpRight } from "lucide-react";
import { MarketingHeader } from "@/components/marketing/header";
import { MarketingFooter } from "@/components/marketing/footer";
import { TemplateCollection } from "@/components/marketing/template-collection";

export default function HomePage() {
  return <div className="bg-[#fbf8f1] text-[#28222a]">
    <MarketingHeader />
    <main>
      <section className="mx-auto grid max-w-7xl items-center gap-9 px-6 pb-14 pt-12 md:grid-cols-[1.05fr_1fr] md:gap-12 md:px-12 md:py-20">
        <div>
          <h1 className="max-w-2xl font-editorial text-6xl leading-[0.99] tracking-[-.055em] sm:text-7xl xl:text-8xl">Give your work a place of its own<span className="text-[#c25435]">.</span></h1>
          <p className="mt-7 max-w-md text-lg leading-relaxed text-[#655a64]">Bring your projects, videos, writing and collaborations together in one portfolio. Share it with one link.</p>
          <form action="/signup" className="mt-8 flex max-w-lg flex-wrap gap-2">
            <label className="flex min-w-48 flex-1 items-center gap-1 rounded-xl border border-[#cfc2b9] bg-white px-3">
              <span aria-hidden="true" className="text-[#756674]">@</span><span className="sr-only">Your creator handle</span>
              <input name="handle" autoCapitalize="none" autoComplete="off" spellCheck={false} minLength={3} maxLength={30} pattern="[a-zA-Z0-9]([a-zA-Z0-9_]|-){2,29}" placeholder="yourname" className="min-w-0 flex-1 bg-transparent py-3 outline-none focus-visible:underline" />
            </label>
            <button className="inline-flex min-h-12 items-center gap-1 rounded-xl bg-[#28222a] px-5 font-semibold text-white hover:bg-[#483b49]">Create portfolio <ArrowUpRight size={17}/></button>
          </form>
          <Link href="/pricing" className="mt-3 inline-block text-sm text-[#675b68] underline underline-offset-4">Free during the pilot</Link>
        </div>
        <figure className="relative mx-auto w-full max-w-xl overflow-hidden rounded-2xl bg-[#dce0cf] p-5 shadow-sm sm:p-8">
          <Link href="/templates/sunday-studio" className="group block overflow-hidden rounded-md bg-[#fffdf8]">
            <Image src="/templates/sunday-studio.webp" alt="Preview the Sunday Studio editorial portfolio design" width={800} height={720} sizes="(min-width:768px) 42vw, 90vw" priority className="aspect-[1.13] w-full object-cover object-top transition-transform duration-300 group-hover:scale-[1.015] motion-reduce:transition-none" />
          </Link>
          <figcaption className="mt-3 flex items-center justify-between gap-3 text-sm"><strong>Sunday Studio</strong><Link href="/templates/sunday-studio" className="inline-flex items-center underline underline-offset-4">Explore demo <ArrowUpRight size={15}/></Link></figcaption>
        </figure>
      </section>
      <section className="border-t border-[#ded4c9] bg-[#fffdf8]"><div className="mx-auto max-w-7xl px-6 py-14 sm:px-12">
        <h2 className="mb-9 font-editorial text-4xl tracking-tight">Choose a starting point</h2><TemplateCollection />
      </div></section>
    </main><MarketingFooter />
  </div>;
}
