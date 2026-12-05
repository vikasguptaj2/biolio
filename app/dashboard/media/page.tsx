import Image from "next/image";
import Link from "next/link";
import { getMediaLibrary } from "@/lib/server/media/library";
import { requireWorkspaceAccess } from "@/lib/server/http/guard";
import { MediaLibraryUploader } from "@/components/media/media-library-uploader";
import { MediaAssetDeleteButton } from "@/components/media/media-asset-delete-button";

export const instant = false;

export default async function MediaLibraryPage({searchParams}:{searchParams:Promise<{page?:string}>}) {
  const {workspaceId} = await requireWorkspaceAccess({minRole:"editor",module:"bio"});
  const page = Math.max(1,Math.min(10000,Number.parseInt((await searchParams).page || "1") || 1));
  const assets = await getMediaLibrary(workspaceId,(page-1)*100);
  return <main className="mx-auto max-w-6xl space-y-8">
    <header className="grid gap-6 border-b border-[#d8cdc0] pb-6 md:grid-cols-[1fr_auto] md:items-end">
      <div><h1 className="font-editorial text-4xl">Media library</h1><p className="mt-3 max-w-lg text-sm leading-6">Save an image here, then choose where it appears in your portfolio. Unused images can be removed safely; images attached to your draft or published site stay protected.</p></div>
      <MediaLibraryUploader />
    </header>
    {!assets.length && <div className="rounded-2xl border border-dashed p-10 text-center">{page === 1 ? "Your uploaded images will appear here." : "You’ve reached the end of your library."}</div>}
    <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">{assets.map(asset => {
      const lockReason = asset.usage === "Unused"
        ? null
        : asset.usage === "Used on live site"
          ? "Used on your live published site"
          : "Used in your current draft";
      return <article key={asset.id} className="overflow-hidden rounded-xl border border-[#ddd2c8] bg-white">
        <div className="relative aspect-[4/3] bg-[#e9e2da]"><Image src={asset.secure_url} alt={asset.alt_text || ""} fill unoptimized className="object-contain" sizes="(min-width:1024px) 30vw, (min-width:640px) 45vw, 100vw" /></div>
        <div className="p-4"><div className="flex flex-wrap items-center justify-between gap-1 text-xs"><strong>{asset.purpose.replaceAll("_"," ")}</strong><span>{asset.usage}</span></div>
        {asset.alt_text && <p className="mt-2 text-sm">{asset.alt_text}</p>}<p className="mt-2 text-xs text-[#685d68]">{asset.format.toUpperCase()} · {Math.ceil(asset.bytes/1024)} KB {asset.width && asset.height ? " · "+asset.width+" × "+asset.height : ""}</p>
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
          <Link className="inline-flex min-h-10 items-center text-sm font-bold underline underline-offset-4" href={"/dashboard/"+(asset.purpose==="blog_cover"?"content":"bio")+"?asset="+asset.id}>Place on site ↗</Link>
          <MediaAssetDeleteButton assetId={asset.id} disabledReason={lockReason} />
        </div></div>
      </article>;
    })}</div>
    <nav aria-label="Media pages" className="flex gap-6 font-semibold">{page>1 && <Link href={"?page="+(page-1)}>Previous images</Link>}{assets.length===100 && <Link href={"?page="+(page+1)}>More images</Link>}</nav>
  </main>;
}
