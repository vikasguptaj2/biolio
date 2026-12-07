"use client";
/* eslint-disable @next/next/no-img-element */

import { useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { ArrowLeft, ArrowUpRight, Plus, Search, Trash2 } from "lucide-react";
import { useStudioDraft } from "@/components/bio/use-studio-draft";
import { StudioMediaPicker, useStudioImages } from "@/components/bio/studio-media-picker";
import type { StudioPost, StudioResponse } from "@/components/bio/studio-model";
import { uploadCloudinaryAsset } from "@/components/media/cloudinary-upload";

const TiptapEditor = dynamic(() => import("@/components/blog/tiptap-editor").then(module => module.TiptapEditor), {
  loading: () => <p role="status" className="p-5 text-sm">Loading the writing editor…</p>,
});
type Article = StudioPost & { clientKey: string; content_markdown?: string };
const button = "inline-flex min-h-10 items-center justify-center gap-2 rounded-lg border border-[#d8cec2] bg-[#fffdf8] px-3 py-2 text-sm font-semibold text-[#302730] hover:bg-[#f6ede1]";
const primary = "inline-flex min-h-10 items-center justify-center gap-2 rounded-lg bg-[#302730] px-4 py-2 text-sm font-semibold text-white";
const input = "mt-1 block w-full rounded-lg border border-[#dbd1c4] bg-white px-3 py-2.5 text-sm font-normal focus-visible:outline-[#a95634]";
function contentForEditor(article: Article) {
  if (article.content_json && Object.keys(article.content_json).length) return article.content_json;
  const oldText = article.content_markdown || article.content_text;
  if (!oldText) return undefined;
  return {type:"doc", content:oldText.split(/\r?\n/).map(text => text ? {type:"paragraph",content:[{type:"text",text}]} : {type:"paragraph"})};
}

export default function ContentDashboardPage() {
  const router = useRouter();
  const [articles, setArticles] = useState<Article[]>([]);
  const [studio, setStudio] = useState<StudioResponse | null>(null);
  const [selected, setSelected] = useState("");
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("all");
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const [insertingImage, setUploading] = useState(false);
  const library = useStudioImages();
  const uploading = insertingImage || library.uploading;
  const imageInput = useRef<HTMLInputElement>(null);
  const pendingImage = useRef<((src: string | null) => void) | null>(null);
  const save = useStudioDraft(JSON.stringify({blogPosts:articles}), Boolean(studio), uploading);
  const initialize = save.initialize;

  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/bio/studio",{cache:"no-store",signal:controller.signal}).then(async response => {
      const result = await response.json();
      if (!response.ok) throw Error(result.error?.message || "Could not load articles.");
      if (controller.signal.aborted) return;
      const data: StudioResponse = result;
      const initial = data.blogPosts.map(post => ({...post,clientKey:post.id || crypto.randomUUID()}));
      setArticles(initial);
      initialize(data.profile.draft_version, JSON.stringify({blogPosts: initial}));
      setStudio(data); setError("");
    }).catch(err => { if (!controller.signal.aborted) setError(err.message || "Could not open your journal."); });
    return () => { controller.abort(); pendingImage.current?.(null); pendingImage.current = null; };
  },[initialize,retry]);

  function start() {
    const clientKey = crypto.randomUUID();
    const article: Article = { clientKey, title:"", slug:"story-"+clientKey.slice(0,8), category:"", excerpt:"", status:"draft", content_json:{}, content_text:"", cover_media_id:null };
    setArticles(items => [article,...items]); setSelected(clientKey);
  }
  function edit(key: string, patch: Partial<Article>) {
    setArticles(items => items.map(item => item.clientKey === key ? {...item,...patch} : item));
  }
  async function back(toStudio = false) {
    if (uploading) return;
    try { await save.flush(); if (toStudio) router.push("/dashboard/bio"); else setSelected(""); }
    catch { /* The draft status provides a retry or conflict resolution. */ }
  }
  async function inlineImage(file?: File) {
    const done = pendingImage.current;
    if (!done) return;
    pendingImage.current = null;
    if (!file) { done(null); return; }
    setUploading(true);
    try {
      const asset = await uploadCloudinaryAsset(file,"blog_cover","image");
      library.remember(asset); done(asset.secure_url);
    } catch(err) { done(null); setError(err instanceof Error ? err.message : "The image could not be uploaded."); }
    finally { setUploading(false); if (imageInput.current) imageInput.current.value = ""; }
  }

  if (!studio) return <div role={error ? "alert" : "status"} className="p-4 text-sm">{error || "Opening your journal…"} {error && <button className={button} onClick={() => setRetry(v=>v+1)}>Retry</button>}</div>;
  const article = articles.find(item => item.clientKey === selected);
  const selectedImage = library.assets.find(item => item.id === library.requested && item.purpose === "blog_cover");
  const filtered = articles.filter(item => (filter === "all" || item.status === filter) && (item.title+" "+item.category+" "+item.slug).toLowerCase().includes(search.trim().toLowerCase()));
  const cover = (post: Article) => post.cover_media_id ? library.assets.find(asset => asset.id === post.cover_media_id)?.secure_url || post.cover_url : null;
  return <div className="mx-auto max-w-5xl space-y-5 px-4 py-6 text-[#29222b] sm:px-6 lg:p-10">
    <header className="flex flex-wrap items-end justify-between gap-4 border-b border-[#ddd2c5] pb-5"><div>
      <button className="mb-3 flex items-center gap-2 text-sm font-semibold text-[#7a4a35]" disabled={uploading} onClick={() => void back(!article)}><ArrowLeft size={15}/> {article ? "All articles" : "Website studio"}</button>
      <h1 className="font-editorial text-4xl font-semibold">{article ? "Article editor" : "Journal"}</h1>
      <p className="mt-2 max-w-xl text-sm text-[#675b62]">{article ? "Your edits save to the website draft as you write." : "Write articles and choose which ones to include the next time you publish."}</p></div>
      {article ? <button className={primary} disabled={uploading} onClick={() => void back(true)}>Review website draft <ArrowUpRight size={15}/></button> : <button className={primary} onClick={start}><Plus size={16}/>Write article</button>}</header>
    <div className="flex flex-wrap items-center gap-3 text-sm" role="status">{uploading ? "Uploading image…" : save.saving ? "Saving draft…" : save.problem ? "Draft needs attention" : save.dirty ? "Unsaved changes" : "Draft saved"}</div>
    {(error || save.problem) && <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-900">{error || save.problem?.message} {save.problem && <button className="ml-2 font-bold underline" onClick={() => {
      if (save.problem?.conflict) { if (confirm("Reload the latest draft and discard unsaved edits in this tab?")) window.location.reload(); }
      else void save.flush().catch(() => {});
    }}>{save.problem.conflict ? "Reload latest draft" : "Retry save"}</button>}</div>}
    {selectedImage && !article && <p className="rounded-lg bg-[#f3e8dc] p-3 text-sm">Open an article to place your selected cover image.</p>}
    {article ? <div className="space-y-5">
      <section className="space-y-4 rounded-xl border border-[#e0d7cc] bg-[#fffdf8] p-4 sm:p-6">
        <label className="block font-semibold">Title<input className={input+" font-editorial text-2xl"} maxLength={180} value={article.title} placeholder="Untitled article" onChange={e => edit(article.clientKey,{title:e.target.value})}/></label>
        <div className="grid gap-4 sm:grid-cols-2"><label className="text-sm font-semibold">Article slug<input className={input} maxLength={80} value={article.slug} onChange={e=>edit(article.clientKey,{slug:e.target.value.toLowerCase().replace(/[^a-z0-9-]/g,"-")})}/></label>
          <label className="text-sm font-semibold">Category<input className={input} maxLength={80} value={article.category || ""} onChange={e=>edit(article.clientKey,{category:e.target.value})}/></label></div>
        <label className="block text-sm font-semibold">Excerpt<textarea className={input} rows={2} maxLength={400} value={article.excerpt || ""} onChange={e=>edit(article.clientKey,{excerpt:e.target.value})}/></label>
        <div><h2 className="mb-2 text-sm font-semibold">Article cover</h2>{cover(article) && <img src={cover(article)!} alt="Current article cover" className="mb-3 max-h-48 rounded-lg object-cover"/>}
          <StudioMediaPicker purpose="blog_cover" label="article cover" library={library} value={article.cover_media_id} onChange={asset=>edit(article.clientKey,{cover_media_id:asset?.id || null,cover_url:asset?.secure_url || null})}/></div>
        <label className="flex min-h-10 items-center gap-2 text-sm font-semibold"><input type="checkbox" className="size-4 accent-[#884428]" disabled={article.status==="soft_hidden"} checked={article.status==="published"} onChange={e=>edit(article.clientKey,{status:e.target.checked ? "published":"draft"})}/>{article.status==="soft_hidden" ? "Hidden by moderation" : "Include in next website publication"}</label>
      </section>
      <input ref={element => {
        imageInput.current = element;
        if (element) element.oncancel = () => { pendingImage.current?.(null); pendingImage.current = null; };
      }} type="file" aria-label="Article body image" hidden accept="image/jpeg,image/png,image/webp,image/avif" onChange={e=>void inlineImage(e.currentTarget.files?.[0])} />
      <TiptapEditor key={article.clientKey} initialContent={contentForEditor(article)} onChange={(json,text)=>edit(article.clientKey,{content_json:json,content_text:text,content_markdown:text})}
        onImageUploadRequest={() => new Promise(resolve => { pendingImage.current?.(null); pendingImage.current=resolve; if (imageInput.current) imageInput.current.click(); else {pendingImage.current=null;resolve(null);} })}/>
    </div> : <><div className="flex flex-wrap gap-3">
      <label className="flex min-w-0 flex-1 items-center gap-2 rounded-lg border border-[#d8cec2] bg-white px-3"><Search size={16}/><input aria-label="Search articles" value={search} onChange={e=>setSearch(e.target.value)} placeholder="Search articles" className="min-w-0 flex-1 py-2 text-sm"/></label>
      <select aria-label="Filter articles" className={button} value={filter} onChange={e=>setFilter(e.target.value)}><option value="all">All articles</option><option value="published">Included in website</option><option value="draft">Draft articles</option><option value="archived">Archived</option></select></div>
      {!filtered.length ? <p className="rounded-xl border border-dashed border-[#d8cec2] p-8 text-sm">{articles.length ? "No articles match this search." : "Your journal is empty. Write your first article to get started."}</p> :
        <div className="grid gap-4 md:grid-cols-2">{filtered.map(post=><article key={post.clientKey} className="overflow-hidden rounded-xl border border-[#e0d7cc] bg-[#fffdf8]">
          {cover(post) && <img src={cover(post)!} alt="" loading="lazy" className="aspect-[2/1] w-full object-cover"/>}<div className="space-y-3 p-5">
          <p className="text-xs font-semibold text-[#7c4b32]">{post.status === "published" ? "Included in website draft" : post.status === "archived" ? "Archived" : post.status === "soft_hidden" ? "Hidden by moderation" : "Draft article"}</p>
          <h2 className="font-editorial text-2xl"><button className="text-left hover:underline" onClick={()=>setSelected(post.clientKey)}>{post.title || "Untitled article"}</button></h2>
          {post.excerpt && <p className="line-clamp-2 text-sm text-[#675b62]">{post.excerpt}</p>}
          <div className="flex flex-wrap items-center gap-3"><button className={button} onClick={()=>setSelected(post.clientKey)}>Edit article</button>
            {studio.publicUrl && studio.liveBlogSlugs?.includes(post.slug) && <a className="text-sm font-semibold underline" href={studio.publicUrl.replace(/\/$/,"")+"/blog/"+encodeURIComponent(post.slug)} target="_blank" rel="noopener noreferrer">Open live article ↗</a>}
            <button className="ml-auto rounded p-2 text-[#914034]" aria-label={"Remove "+(post.title || "article")} onClick={()=>{ if (confirm("Remove this article from your draft? Publish your website to apply this change to the live site.")) setArticles(items=>items.filter(item=>item.clientKey!==post.clientKey)); }}><Trash2 size={16}/></button></div>
        </div></article>)}</div>}</>}
  </div>;
}

