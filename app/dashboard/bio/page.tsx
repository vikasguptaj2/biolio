"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
/* eslint-disable @next/next/no-img-element */
import { ArrowDown, ArrowUp, ArrowUpRight, Check, Copy, Eye, Globe2, LockKeyhole, Monitor, Plus, Smartphone, Trash2 } from "lucide-react";
import { resolveBioTemplate } from "@/lib/design-tokens";
import { TemplatePicker } from "@/components/bio/template-picker";
import { PortfolioSite } from "@/components/bio/portfolio-site";
import { DraftPreviewFrame } from "@/components/bio/draft-preview-frame";
import { StudioMediaPicker, useStudioImages } from "@/components/bio/studio-media-picker";
import { useStudioDraft } from "@/components/bio/use-studio-draft";
import { previewSnapshot } from "@/components/bio/studio-preview";
import { initializeDraft, sectionNames, type DraftRow, type StudioDraft, type ItemStatus, type StudioResponse } from "@/components/bio/studio-model";

const panels = ["Profile", "Projects", "Links", "Collaborations", "Journal", "Appearance", "Sections", "Search", "Inquiries"] as const;
type Panel = typeof panels[number];
const secondary = "inline-flex min-h-10 items-center justify-center gap-2 rounded-lg border border-[#d8cec2] bg-[#fffdf8] px-3 py-2 text-sm font-semibold text-[#342c35] hover:bg-[#f5ede2] focus-visible:outline-2 disabled:opacity-50";
const primary = "inline-flex min-h-10 items-center justify-center gap-2 rounded-lg bg-[#29222b] px-4 py-2 text-sm font-semibold text-white hover:bg-[#443541] focus-visible:outline-2 disabled:opacity-50";
const box = "space-y-4 rounded-xl border border-[#e0d7cc] bg-[#fffdf9] p-4 sm:p-5";

function Field({ label, value, onChange, limit = 120, multiline = false, hint }: {
  label: string; value?: string | null; onChange: (value: string) => void; limit?: number; multiline?: boolean; hint?: string;
}) {
  const props = { value: value || "", maxLength: limit, placeholder: hint, onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => onChange(e.target.value),
    className: "block w-full min-w-0 rounded-lg border border-[#d9cfc3] bg-white px-3 py-2.5 text-sm font-normal text-[#29222b] focus:border-[#9c4f34] focus:outline-2 focus:outline-[#f0d7c7]" };
  return <label className="block space-y-1.5 text-sm font-semibold"><span>{label}</span>{multiline ? <textarea rows={4} {...props}/> : <input {...props}/>}</label>;
}
function Toggle({ label, checked, onChange, disabled = false }: { label: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return <label className="inline-flex min-h-10 items-center gap-2 text-sm"><input type="checkbox" className="size-4 accent-[#884428]" checked={checked} disabled={disabled} onChange={e => onChange(e.target.checked)} />{label}</label>;
}
function ItemVisibility({ value, onChange }: { value: ItemStatus; onChange: (status: ItemStatus) => void }) {
  if (value === "soft_hidden") return <p className="text-sm font-semibold">Hidden by moderation</p>;
  return <label className="flex flex-wrap items-center gap-2 text-sm font-semibold">Website visibility
    <select className="rounded-lg border border-[#d9cfc3] bg-white px-3 py-2" value={value} onChange={event => onChange(event.target.value as ItemStatus)}>
      <option value="published">Include on next publish</option>
      <option value="draft">Keep as draft</option>
      <option value="archived">Archived</option>
    </select>
  </label>;
}
function Heading({ title, children }: { title: string; children?: ReactNode }) {
  return <div className="flex flex-wrap items-center justify-between gap-3"><h2 className="font-editorial text-2xl font-semibold">{title}</h2>{children}</div>;
}

export default function BioStudioPage() {
  const router = useRouter();
  const [data, setData] = useState<StudioResponse | null>(null);
  const [draft, setDraft] = useState<StudioDraft | null>(null);
  const [chosenPanel, setPanel] = useState<Panel | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [mobile, setMobile] = useState(true);
  const [publicUrl, setPublicUrl] = useState<string | null>(null);
  const [liveVersion, setLiveVersion] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [problem, setProblem] = useState("");
  const [reload, setReload] = useState(0);
  const actionRequest = useRef<{key: string; id: string} | null>(null);
  const actionLock = useRef(false);
  const library = useStudioImages();
  const autosave = useStudioDraft(JSON.stringify(draft || {}), Boolean(draft), library.uploading, busy);
  const initialize = autosave.initialize;

  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/bio/studio", { cache: "no-store", signal: controller.signal }).then(async r => {
      const result = await r.json();
      if (!r.ok) throw Error(result.error?.message || "Could not load this workspace.");
      if (controller.signal.aborted) return;
      const studio: StudioResponse = result;
      const params = new URLSearchParams(window.location.search);
      const requestedTemplate = params.get("template");
      const initial = initializeDraft(studio);
      initialize(studio.profile.draft_version, JSON.stringify(initial));
      if (requestedTemplate) {
        initial.templateId = resolveBioTemplate(requestedTemplate).id;
        setPanel("Appearance");
        const location = new URL(window.location.href);
        location.searchParams.delete("template");
        window.history.replaceState(window.history.state, "", location);
      }
      setExpanded(params.get("preview") === "1");
      setData(studio); setDraft(initial);
      setPublicUrl(studio.publicUrl || null); setLiveVersion(studio.profile.published_draft_version);
      setProblem(""); setNotice("");
    }).catch(err => { if (!controller.signal.aborted) setProblem(err.message || "Could not load this workspace."); });
    return () => controller.abort();
  }, [initialize, reload]);

  const selectedImage = library.assets.find(image => image.id === library.requested);
  const panel = chosenPanel || (selectedImage?.purpose === "collab_logo" ? "Collaborations" : selectedImage?.purpose === "gallery" ? "Projects" : "Profile");

  function change<T extends keyof StudioDraft>(key: T, value: StudioDraft[T]) {
    setDraft(current => current ? { ...current, [key]: value } : current);
  }
  function editRow<K extends "links" | "gallery" | "collaborations">(collection: K, row: DraftRow, fields: Partial<StudioDraft[K][number]>) {
    setDraft(current => current ? { ...current, [collection]: current[collection].map(item => item.clientKey === row.clientKey ? { ...item, ...fields } : item) } : current);
  }
  function remove(collection: "links" | "gallery" | "collaborations", row: DraftRow) {
    setDraft(current => current ? { ...current, [collection]: current[collection].filter(item => item.clientKey !== row.clientKey) } : current);
  }
  async function publication(action: "publish" | "unpublish") {
    if (actionLock.current || library.uploading || !data || (action === "unpublish" && !window.confirm("Take your website offline? Your content stays in your private draft."))) return;
    actionLock.current = true; setBusy(true); setProblem(""); setNotice("");
    try {
      const version = action === "unpublish" ? await autosave.committedVersion() : await autosave.flush();
      const key = action + ":" + version;
      if (actionRequest.current?.key !== key) actionRequest.current = { key, id: crypto.randomUUID() };
      const res = await fetch("/api/bio/studio/publication", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, expectedDraftVersion: version, requestId: actionRequest.current.id }) });
      const result = await res.json();
      if (!res.ok || !Number.isSafeInteger(result.draft_version)) {
        const message = result.error?.message || "Could not update publication. Retry to check the result.";
        if (res.status === 409) autosave.reportConflict(message);
        throw Error(message);
      }
      autosave.acknowledgeVersion(result.draft_version);
      setPublicUrl(result.published ? result.publicUrl : null); setLiveVersion(result.published_draft_version);
      setNotice(result.published ? "Published. Your link is ready to share." : "Your website is now private.");
      actionRequest.current = null;
    } catch (error) { setProblem(error instanceof Error ? error.message : "Could not update publication."); }
    finally { actionLock.current = false; setBusy(false); }
  }
  async function copy() {
    if (!publicUrl) return;
    try { await navigator.clipboard.writeText(new URL(publicUrl, window.location.origin).href); setNotice("Website link copied."); }
    catch { setProblem("Copy the address from Open website."); }
  }
  if (!data || !draft) return <div className={box} role={problem ? "alert" : "status"}>{problem || "Opening your website studio…"} {problem && <button className={secondary} onClick={() => setReload(n => n + 1)}>Retry</button>}</div>;

  const handle = data.profile.handle || data.workspace.slug;
  const imageUrl = (id?: string | null) => library.assets.find(image => image.id === id)?.secure_url;
  const snapshot = previewSnapshot(draft, data, imageUrl);
  const preview = <PortfolioSite handle={handle} snapshot={snapshot} preview />;
  const changed = Boolean(publicUrl && (autosave.dirty || liveVersion !== autosave.version));
  const saveStatus = library.uploading ? "Attaching image…" : autosave.problem ? "Draft needs attention" : autosave.saving ? "Saving draft…" : autosave.dirty ? "Unsaved changes" : "Draft saved";
  const sectionLabel = publicUrl ? changed ? "Live · unpublished edits" : "Live website" : "Private draft";
  function removeButton(collection: "links" | "gallery" | "collaborations", row: DraftRow, name: string) {
    return <button type="button" className={secondary} aria-label={"Remove " + name} onClick={() => remove(collection, row)}><Trash2 size={15}/></button>;
  }

  return <div className="mx-auto max-w-[1520px] space-y-5 px-4 py-6 text-[#29222b] sm:px-6 lg:p-10">
    <header className="flex flex-wrap items-end justify-between gap-4 border-b border-[#dbd1c5] pb-5">
      <div><p className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-[#76462f]">{publicUrl ? <Globe2 size={14}/> : <LockKeyhole size={14}/>} {sectionLabel}</p>
        <h1 className="font-editorial text-4xl font-semibold tracking-tight sm:text-5xl">Website studio</h1>
        <p className="mt-2 text-sm text-[#685d64]">@{handle} · {resolveBioTemplate(draft.templateId).name}</p></div>
      <div className="flex flex-wrap gap-2"><button className={secondary} onClick={() => setExpanded(!expanded)}><Eye size={16}/>{expanded ? "Back to editor" : "Preview draft"}</button>
        <button className={primary} disabled={busy || library.uploading || !!autosave.problem?.conflict || (!!publicUrl && !changed)} onClick={() => void publication("publish")}>{busy ? "Updating…" : publicUrl ? "Publish edits" : "Publish website"} <ArrowUpRight size={16}/></button></div>
    </header>
    <div className="flex flex-wrap items-center justify-between gap-2 text-sm"><span className="flex items-center gap-2" role="status"><Check size={15}/> {saveStatus}</span>
      {publicUrl ? <div className="flex flex-wrap items-center gap-4"><a className="font-semibold underline" target="_blank" rel="noopener noreferrer" href={publicUrl}>Open website ↗</a><button onClick={() => void copy()} className="inline-flex items-center gap-1"><Copy size={14}/>Copy link</button><button disabled={busy || library.uploading} className="underline" onClick={() => void publication("unpublish")}>Unpublish</button></div>
      : <span className="text-[#685d64]">Publish when you’re ready to share.</span>}</div>
    {(problem || autosave.problem) && <div role="alert" className="flex flex-wrap items-center gap-3 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-900">{problem || autosave.problem?.message}
      {autosave.problem && <button className="font-semibold underline" onClick={() => {
        if (autosave.problem?.conflict) { if (confirm("Reload the latest draft and discard unsaved edits in this tab?")) window.location.reload(); }
        else void autosave.flush().catch(() => {});
      }}>{autosave.problem.conflict ? "Reload latest draft" : "Retry save"}</button>}</div>}
    {notice && <p role="status" className="rounded-lg bg-[#e4f0e8] p-3 text-sm text-[#25573e]">{notice}</p>}
    {expanded ? <section className="space-y-3"><div className="flex items-center justify-between"><h2 className="font-editorial text-2xl">Draft preview</h2>
      <div className="flex gap-1"><button className={secondary} aria-pressed={mobile} onClick={() => setMobile(true)}><Smartphone size={15}/>Phone</button><button className={secondary} aria-pressed={!mobile} onClick={() => setMobile(false)}><Monitor size={15}/>Desktop</button></div></div>
      <DraftPreviewFrame mobile={mobile}>{preview}</DraftPreviewFrame></section> :
    <div className="grid min-w-0 items-start gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(280px,360px)]">
      <div className="min-w-0 space-y-4"><nav aria-label="Website editor sections" className="flex gap-1 overflow-x-auto border-b border-[#d9cec1] pb-2 xl:flex-wrap">
        {panels.map(name => <button key={name} type="button" aria-current={name === panel ? "page" : undefined} onClick={() => setPanel(name)} className={"shrink-0 rounded-md px-3 py-2 text-sm font-semibold " + (name === panel ? "bg-[#312730] text-white" : "text-[#5d5058] hover:bg-[#eee5da]")}>{name}</button>)}</nav>
      <fieldset disabled={busy} className="min-w-0 space-y-4">
      {panel === "Profile" && <><section className={box}><Heading title="Introduction"/>
        <div className="grid gap-4 sm:grid-cols-2"><Field label="Display name" value={draft.displayName} limit={80} onChange={v => change("displayName",v)}/><Field label="Category" value={draft.category} limit={80} onChange={v => change("category",v)}/></div>
        <Field label="Headline" value={draft.tagline} onChange={v => change("tagline",v)}/><Field multiline label="Short introduction" value={draft.shortBio} limit={160} onChange={v => change("shortBio",v)}/>
        <Field multiline label="About me" value={draft.aboutStory} limit={2500} onChange={v => change("aboutStory",v)}/><Field label="Location" value={draft.location} limit={80} onChange={v => change("location",v)}/>
      </section><section className={box}><Heading title="Profile images"/>
        {(["avatar","cover"] as const).map(purpose => {
          const key = purpose === "avatar" ? "avatarMediaId" : "coverMediaId";
          const src = snapshot.profile?.[purpose === "avatar" ? "avatar_url" : "cover_url"];
          return <div key={purpose} className="space-y-2"><h3 className="text-sm font-bold">{purpose === "avatar" ? "Profile photo" : "Cover image"}</h3>{src && <img alt={purpose === "avatar" ? "Current profile photo" : "Current cover"} src={src} className={purpose === "avatar" ? "size-16 rounded-full object-cover" : "h-28 w-full rounded-lg object-cover"}/>}
          <StudioMediaPicker label={purpose} purpose={purpose} library={library} value={draft[key]} onChange={asset => change(key, asset?.id || null)}/></div>})}
      </section></>}
      {panel === "Projects" && <section className={box}><Heading title="Portfolio projects"/>
        <div className="flex flex-wrap gap-2">{(["image","video_embed"] as const).map(type => <button key={type} className={secondary} onClick={() => change("gallery", [...draft.gallery, {clientKey:crypto.randomUUID(),title:"", caption:"", category:"", external_url:"", status:"published", media_type:type,is_featured:false}])}><Plus size={15}/>{type === "image" ? "Add image project" : "Link a video"}</button>)}</div>
        {selectedImage?.purpose === "gallery" && !draft.gallery.some(item => item.media_asset_id === selectedImage.id) && <button className={primary} onClick={() => change("gallery", [...draft.gallery, {clientKey:crypto.randomUUID(), title:selectedImage.alt_text || "Portfolio image", caption:"",category:"",external_url:selectedImage.secure_url,media_asset_id:selectedImage.id,status:"published",media_type:"image",is_featured:false}])}>Create project with selected image</button>}
        {!draft.gallery.length && <p className="text-sm text-[#695d64]">Add photos or link videos from YouTube, X, Google Drive and other platforms.</p>}
        {draft.gallery.map(row => <article key={row.clientKey} className="space-y-3 border-t border-[#e4d9cd] pt-5">
          <Heading title={row.title || (row.media_type === "image" ? "Image project" : "Video project")}>{removeButton("gallery",row,row.title || "project")}</Heading>
          {row.media_type === "image" ? <>{row.external_url && <img src={row.external_url} alt={row.title || "Project image"} className="h-36 w-full rounded-lg object-cover"/>}<StudioMediaPicker purpose="gallery" label="project image" value={row.media_asset_id} library={library} onChange={asset => editRow("gallery", row, {media_asset_id:asset?.id || null, external_url:asset?.secure_url || ""})}/></>
          : <Field label="Public video link" value={row.external_url} limit={2048} hint="https://…" onChange={v => editRow("gallery",row,{external_url:v})}/>}
          <div className="grid gap-3 sm:grid-cols-2"><Field label="Project title" value={row.title} onChange={v => editRow("gallery",row,{title:v})}/><Field label="Category" value={row.category} limit={80} onChange={v => editRow("gallery",row,{category:v})}/></div>
          <Field multiline label="Project description" value={row.caption} limit={500} onChange={v => editRow("gallery",row,{caption:v})}/>
          <ItemVisibility value={row.status} onChange={status => editRow("gallery",row,{status})}/>
          <Toggle label="Feature this project" checked={row.is_featured} onChange={checked => change("gallery",draft.gallery.map(item => ({...item,is_featured:checked && row.clientKey === item.clientKey})))}/>
        </article>)}</section>}
      {panel === "Links" && <section className={box}><Heading title="Social links"><button className={secondary} onClick={() => change("links", [...draft.links,{clientKey:crypto.randomUUID(),title:"",url:"",is_visible:true}])}><Plus size={15}/>Add link</button></Heading>
        {!draft.links.length && <p className="text-sm text-[#695d64]">Add a social profile, website, email or phone number.</p>}
        {draft.links.map(row => <article key={row.clientKey} className="grid items-end gap-3 border-t pt-4 sm:grid-cols-2"><Field label="Link title" value={row.title} onChange={v => editRow("links",row,{title:v})}/><Field label="Destination" value={row.url} limit={2048} hint="https://…" onChange={v => editRow("links",row,{url:v})}/><Toggle label="Show on website" checked={row.is_visible} onChange={v => editRow("links",row,{is_visible:v})}/><div className="justify-self-end">{removeButton("links",row,row.title || "link")}</div></article>)}</section>}
      {panel === "Collaborations" && <section className={box}><Heading title="Collaborations"><button className={secondary} onClick={() => change("collaborations",[...draft.collaborations,{clientKey:crypto.randomUUID(),status:"published",brand_name:"", campaign_title:"", campaign_summary:"",collab_year:"",case_study_url:""}])}><Plus size={15}/>Add collaboration</button></Heading>
        {!draft.collaborations.length && <p className="text-sm text-[#695d64]">Credit a client or partner and share the work you did together.</p>}
        {draft.collaborations.map(row => <article key={row.clientKey} className="space-y-3 border-t pt-4">
          <div className="flex justify-end">{removeButton("collaborations",row,row.brand_name || "collaboration")}</div>
          <div className="grid gap-3 sm:grid-cols-2"><Field label="Brand or client" value={row.brand_name} limit={100} onChange={v => editRow("collaborations",row,{brand_name:v})}/><Field label="Campaign or role" value={row.campaign_title} onChange={v => editRow("collaborations",row,{campaign_title:v})}/></div>
          <Field multiline label="Campaign summary" value={row.campaign_summary} limit={1000} onChange={v => editRow("collaborations",row,{campaign_summary:v})}/>
          <div className="grid gap-3 sm:grid-cols-2"><Field label="Year" value={row.collab_year} limit={10} onChange={v => editRow("collaborations",row,{collab_year:v})}/><Field label="Case study URL" value={row.case_study_url} limit={2048} onChange={v => editRow("collaborations",row,{case_study_url:v})}/></div>
          {(imageUrl(row.logo_media_id) || row.logo_url) && <img alt={row.brand_name + " logo"} src={imageUrl(row.logo_media_id) || row.logo_url || ""} className="h-12 w-auto max-w-32 object-contain"/>}
          <ItemVisibility value={row.status} onChange={status => editRow("collaborations",row,{status})}/>
          <StudioMediaPicker label="partner logo" purpose="collab_logo" library={library} value={row.logo_media_id} onChange={asset => editRow("collaborations",row,{logo_media_id:asset?.id || null,logo_url:asset?.secure_url || null})}/>
        </article>)}</section>}
      {panel === "Appearance" && <section className={box}><Heading title="Portfolio template"/><TemplatePicker value={draft.templateId} onChange={v => change("templateId",v)}/></section>}
      {panel === "Journal" && <section className={box}><Heading title="Journal"/><p className="text-sm">Write articles and choose their cover images in the journal. Publish your website to release the next edition.</p>
        <button className={primary} disabled={library.uploading} onClick={async () => { try { await autosave.flush(); router.push("/dashboard/content"); } catch { /* The save error remains visible. */ } }}>Open journal editor <ArrowUpRight size={15}/></button>
        {data.blogPosts.map(post => <div key={post.id || post.slug} className="border-t pt-2 text-sm">{post.title} · {post.status === "published" ? "Included in website draft" : post.status === "soft_hidden" ? "Hidden by moderation" : post.status === "archived" ? "Archived" : "Draft article"}</div>)}</section>}
      {panel === "Sections" && <section className={box}><Heading title="Page sections"/><p className="text-sm">Choose which sections appear and move them into order.</p>{draft.sectionOrder.map((key,index) => <div key={key} className="flex items-center justify-between gap-3 border-t pt-2"><Toggle label={sectionNames[key]} checked={draft.sectionsVisibility[key]} onChange={v => change("sectionsVisibility",{...draft.sectionsVisibility,[key]:v})}/><div className="flex gap-1">{[-1,1].map(step => <button key={step} className={secondary} disabled={index+step < 0 || index+step >= draft.sectionOrder.length} aria-label={"Move " + sectionNames[key] + (step<0?" up":" down")} onClick={() => {const order=[...draft.sectionOrder];[order[index],order[index+step]]=[order[index+step],order[index]];change("sectionOrder",order);}}>{step < 0 ? <ArrowUp size={15}/> : <ArrowDown size={15}/>}</button>)}</div></div>)}</section>}
      {panel === "Search" && <section className={box}><Heading title="Search & sharing"/><Field label="Search title" value={draft.seoTitle} onChange={v => change("seoTitle",v)}/><Field multiline label="Search description" value={draft.seoDescription} limit={300} onChange={v => change("seoDescription",v)}/><div className="flex flex-col items-start"><Toggle label="Allow search engines to index the published site" checked={draft.allowIndexing} onChange={v => change("allowIndexing",v)}/><Toggle label="Show Built with Biolio" disabled={!data.entitlements.canRemoveBranding} checked={draft.showBiolioBranding} onChange={v => change("showBiolioBranding",v)}/></div></section>}
      {panel === "Inquiries" && <section className={box}><Heading title="Business inquiries"/>{!data.inquiries.length ? <p className="text-sm">Messages from your published contact form will appear here.</p> : data.inquiries.map(msg => <article key={msg.id} className="space-y-1 border-t pt-3"><h3 className="font-semibold">{msg.sender_name}</h3><p className="break-all text-sm">{msg.sender_email} · {msg.budget_range}</p><p className="whitespace-pre-wrap break-words text-sm">{msg.message}</p></article>)}</section>}
      </fieldset></div>
      <aside className="hidden min-w-0 space-y-2 xl:sticky xl:top-6 xl:block"><div className="flex items-center justify-between"><h2 className="text-sm font-semibold">Phone preview</h2><button className="text-sm underline" onClick={() => setExpanded(true)}>Expand</button></div><DraftPreviewFrame mobile>{preview}</DraftPreviewFrame></aside>
    </div>}
  </div>;
}
