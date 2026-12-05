import Image from "next/image";
import Link from "next/link";
import { ArrowUpRight, BookOpen, Eye, ImageIcon, Inbox, MousePointerClick } from "lucide-react";
import { resolveBioTemplate } from "@/lib/design-tokens";
import { getDashboardPortfolio } from "@/lib/server/bio/dashboard-portfolio";
import { createClient, getSessionContext } from "@/lib/supabase/server";

export const instant = false;

export default async function DashboardPage() {
  const { workspace } = await getSessionContext();
  if (!workspace) return null;
  const db = await createClient();
  const [site, views, clicks, articles, media, inquiries] = await Promise.all([
    getDashboardPortfolio(workspace.id),
    db.from("analytics_events").select("id", { head: true, count: "exact" }).eq("workspace_id", workspace.id).eq("event_type", "bio.page_view"),
    db.from("analytics_events").select("id", { head: true, count: "exact" }).eq("workspace_id", workspace.id).eq("event_type", "bio.link_click"),
    db.from("bio_blog_posts").select("id", { head: true, count: "exact" }).eq("workspace_id", workspace.id),
    db.from("media_assets").select("id", { head: true, count: "exact" }).eq("workspace_id", workspace.id).in("lifecycle_state", ["finalized", "published"]),
    db.from("bio_contact_submissions").select("id", { head: true, count: "exact" }).eq("workspace_id", workspace.id),
  ]);
  const template = site.profile ? resolveBioTemplate(site.profile.template_id) : null;
  const stats = [
    { label: "Portfolio views", result: views, Icon: Eye, href: "/dashboard/analytics" },
    { label: "Link clicks", result: clicks, Icon: MousePointerClick, href: "/dashboard/analytics" },
    { label: "Inquiries", result: inquiries, Icon: Inbox, href: "/dashboard/inquiries" },
  ];
  const sections = [
    { label: "Articles", result: articles, Icon: BookOpen, href: "/dashboard/content", action: "Manage articles" },
    { label: "Uploaded images", result: media, Icon: ImageIcon, href: "/dashboard/media", action: "Open library" },
  ];

  return <div className="mx-auto max-w-6xl space-y-8 px-5 py-8 md:p-10">
    <section className="grid overflow-hidden rounded-3xl bg-[#232a25] text-[#fbf7ee] sm:grid-cols-[3fr_2fr]">
      <div className="flex flex-col items-start justify-center p-6 sm:p-10">
        <p className="mb-4 text-sm text-[#d5ddc9]">{site.unavailable ? "Publication status unavailable" : site.liveHandle ? "Published portfolio" : site.profile?.moderation_state !== "normal" ? "Portfolio under review" : "Private draft"}</p>
        <h1 className="break-words font-editorial text-4xl leading-tight md:text-5xl">{site.profile?.display_name || workspace.name}</h1>
        <p className="my-4 max-w-md text-sm leading-relaxed text-[#e1e4d9]">{site.liveHandle ? "Edit your next update in the studio. Visitors see the version you last published." : "Add your work and preview the design in your studio. Publish when you’re ready to share it."}</p>
        <div className="mt-1 flex flex-wrap gap-3"><Link className="rounded-lg bg-[#e1efb8] px-4 py-3 text-sm font-bold text-[#252e21]" href="/dashboard/bio">Open website studio</Link>
        {site.liveHandle && <Link className="inline-flex items-center gap-2 rounded-lg border border-white/40 px-4 py-3 text-sm font-bold" href={"/" + site.liveHandle} target="_blank" rel="noopener">Visit /{site.liveHandle}<ArrowUpRight size={16} /></Link>}</div>
      </div>
      {template && <div className="relative min-h-36 bg-[#e3ded0] sm:min-h-56">
        <Image src={template.previewImage} alt="" sizes="(min-width: 768px) 35vw, 100vw" fill className="object-cover object-top" />
        <span className="absolute bottom-3 left-3 rounded-md bg-[#fffdf7] px-2.5 py-1.5 text-xs font-bold text-[#242822]">Design · {template.name}</span>
      </div>}
    </section>
    <section><div className="mb-4 flex flex-wrap items-baseline justify-between gap-2"><h2 className="font-editorial text-2xl font-semibold">Audience activity</h2><Link href="/dashboard/analytics" className="text-sm font-semibold underline">View analytics</Link></div>
      <div className="grid gap-3 sm:grid-cols-3">{stats.map(({ label, result, Icon, href }) => <Link key={label} href={href} className="rounded-xl border border-[#ddd4c8] bg-[#fffdf8] p-5"><div className="flex items-center gap-2 text-sm text-[#655d68]"><Icon size={16}/>{label}</div><div className="mt-3 font-editorial text-3xl font-semibold">{result.error || result.count === null ? "Unavailable" : result.count.toLocaleString()}</div><span className="text-xs text-[#635c65]">All time</span></Link>)}</div>
    </section>
    <section><h2 className="mb-4 font-editorial text-2xl font-semibold">Your content</h2><div className="grid gap-3 sm:grid-cols-2">{sections.map(({ label, result, Icon, href, action }) => <Link key={label} href={href} className="flex items-center gap-4 rounded-xl border border-[#ddd4c8] bg-[#fffdf8] p-5"><Icon aria-hidden size={21}/><div className="flex-1"><h3 className="font-semibold">{label}</h3><span className="text-sm text-[#635c65]">{action}</span></div><span className="font-editorial text-2xl">{result.error || result.count === null ? "—" : result.count}</span><ArrowUpRight aria-hidden size={16}/></Link>)}</div></section>
  </div>;
}
