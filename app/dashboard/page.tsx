import Image from "next/image";
import Link from "next/link";
import { ArrowUpRight, BookOpen, Eye, ImageIcon, Inbox, MousePointerClick } from "lucide-react";
import { CopyWebsiteButton } from "@/components/dashboard/copy-website-button";
import { resolveBioTemplate } from "@/lib/design-tokens";
import { getDashboardPortfolio } from "@/lib/server/bio/dashboard-portfolio";
import { createClient, getSessionContext } from "@/lib/supabase/server";

export const instant = false;

export default async function DashboardPage() {
  const { bioWorkspace, authorizedWorkspaces } = await getSessionContext();
  if (!bioWorkspace) {
    if (!authorizedWorkspaces.length) return null;
    return (
      <div className="mx-auto max-w-4xl space-y-6 px-5 py-10">
        <section className="rounded-3xl border border-[#ddd4c8] bg-[#fffdf8] p-8 shadow-xs space-y-4">
          <p className="text-xs font-bold uppercase tracking-wider text-[#d44d22]">Multi-product creator workspace</p>
          <h1 className="font-editorial text-3xl font-bold text-[#211b29]">Manage InstaDM or claim your BioLink handle</h1>
          <p className="max-w-2xl text-sm leading-relaxed text-[#655d68]">
            Your account belongs to {authorizedWorkspaces.length} InstaDM workspace{authorizedWorkspaces.length === 1 ? "" : "s"}, and you have not claimed a personal BioLink portfolio handle yet.
          </p>
          <div className="flex flex-wrap gap-3 pt-2">
            <Link
              href="/dashboard/automation"
              className="inline-flex min-h-11 items-center rounded-lg bg-[#211b29] px-5 py-2.5 text-sm font-bold text-white hover:bg-[#3a3040]"
            >
              Open InstaDM workspaces
            </Link>
            <Link
              href="/onboarding"
              className="inline-flex min-h-11 items-center rounded-lg border border-[#d6ccbe] bg-white px-5 py-2.5 text-sm font-bold text-[#211b29] hover:bg-[#f5ede2]"
            >
              Claim personal BioLink handle
            </Link>
          </div>
        </section>
      </div>
    );
  }
  const workspace = bioWorkspace;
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
        <p className="mb-4 text-sm text-[#d5ddc9]">{site.unavailable ? "Publication status unavailable" : site.liveHandle ? "Published portfolio" : site.profile && site.profile.moderation_state !== "normal" ? "Portfolio under review" : "Private draft"}</p>
        <h1 className="break-words font-editorial text-4xl leading-tight md:text-5xl">{site.profile?.display_name || workspace.name}</h1>
        <p className="my-4 max-w-md text-sm leading-relaxed text-[#e1e4d9]">{site.liveHandle ? "Edit your next update in the studio. Visitors see the version you last published." : "Add your work and preview the design in your studio. Publish when you’re ready to share it."}</p>
        <div className="mt-1 flex flex-wrap items-center gap-3"><Link className="inline-flex min-h-11 items-center rounded-lg bg-[#e1efb8] px-4 py-2.5 text-sm font-bold text-[#252e21]" href="/dashboard/bio">Open website studio</Link>
        {site.liveHandle && (
          <>
            <Link className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-white/40 px-4 py-2.5 text-sm font-bold" href={"/" + site.liveHandle} target="_blank" rel="noopener">Visit /{site.liveHandle}<ArrowUpRight size={16} aria-hidden /></Link>
            <CopyWebsiteButton path={"/" + site.liveHandle} />
          </>
        )}</div>
      </div>
      {template && <div className="relative min-h-36 bg-[#e3ded0] sm:min-h-56">
        <Image src={template.previewImage} alt="" sizes="(min-width: 768px) 35vw, 100vw" fill className="object-cover object-top" />
        <span className="absolute bottom-3 left-3 rounded-md bg-[#fffdf7] px-2.5 py-1.5 text-xs font-bold text-[#242822]">Design · {template.name}</span>
      </div>}
    </section>
    {(site.unavailable || stats.some((item) => item.result.error) || sections.some((item) => item.result.error)) && (
      <div role="status" className="rounded-2xl border border-[#e3c78d] bg-[#fdf4df] px-4 py-3 text-sm text-[#573e09]">
        Some workspace summary metrics could not be loaded right now. Open individual sections below or refresh to retry.
      </div>
    )}
    {!site.liveHandle && !site.unavailable && (!site.profile?.moderation_state || site.profile.moderation_state === "normal") && (
      <section aria-labelledby="launch-checklist-heading" className="rounded-2xl border border-[#ddd4c8] bg-[#fffdf8] p-5 sm:p-6">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div>
            <h2 id="launch-checklist-heading" className="font-editorial text-2xl font-semibold">Launch your portfolio</h2>
            <p className="mt-1 text-sm text-[#655d68]">Your draft stays private until you publish it in the studio.</p>
          </div>
          <Link href="/dashboard/bio" className="text-sm font-semibold underline">Go to Website Studio</Link>
        </div>
        <ol className="mt-4 grid gap-3 sm:grid-cols-3">
          <li className="rounded-xl border border-[#e6dfd4] bg-[#f9f6f0] p-4">
            <span className="text-xs font-semibold uppercase tracking-wide text-[#655d68]">Step 1</span>
            <p className="mt-1 font-semibold">Pick a template &amp; write your bio</p>
            <p className="mt-1 text-xs text-[#635c65]">Choose Sunday Studio, Night Signal, or Sticker Club and set your headline.</p>
          </li>
          <li className="rounded-xl border border-[#e6dfd4] bg-[#f9f6f0] p-4">
            <span className="text-xs font-semibold uppercase tracking-wide text-[#655d68]">Step 2</span>
            <p className="mt-1 font-semibold">Add work, links &amp; writing</p>
            <p className="mt-1 text-xs text-[#635c65]">Upload project shots, embed YouTube videos, or draft a journal article.</p>
          </li>
          <li className="rounded-xl border border-[#e6dfd4] bg-[#f9f6f0] p-4">
            <span className="text-xs font-semibold uppercase tracking-wide text-[#655d68]">Step 3</span>
            <p className="mt-1 font-semibold">Publish &amp; share your handle</p>
            <p className="mt-1 text-xs text-[#635c65]">Reserve your handle and go live whenever your preview looks right.</p>
          </li>
        </ol>
      </section>
    )}
    <section><div className="mb-4 flex flex-wrap items-baseline justify-between gap-2"><h2 className="font-editorial text-2xl font-semibold">Audience activity</h2><Link href="/dashboard/analytics" className="text-sm font-semibold underline">View analytics</Link></div>
      <div className="grid gap-3 sm:grid-cols-3">{stats.map(({ label, result, Icon, href }) => <Link key={label} href={href} className="rounded-xl border border-[#ddd4c8] bg-[#fffdf8] p-5"><div className="flex items-center gap-2 text-sm text-[#655d68]"><Icon size={16}/>{label}</div><div className="mt-3 font-editorial text-3xl font-semibold">{result.error || result.count === null ? "Unavailable" : result.count.toLocaleString()}</div><span className="text-xs text-[#635c65]">All time</span></Link>)}</div>
    </section>
    <section><h2 className="mb-4 font-editorial text-2xl font-semibold">Your content</h2><div className="grid gap-3 sm:grid-cols-2">{sections.map(({ label, result, Icon, href, action }) => <Link key={label} href={href} className="flex items-center gap-4 rounded-xl border border-[#ddd4c8] bg-[#fffdf8] p-5"><Icon aria-hidden size={21}/><div className="flex-1"><h3 className="font-semibold">{label}</h3><span className="text-sm text-[#635c65]">{action}</span></div><span className="font-editorial text-2xl">{result.error || result.count === null ? "—" : result.count}</span><ArrowUpRight aria-hidden size={16}/></Link>)}</div></section>
  </div>;
}
