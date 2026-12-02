"use client";

import { useCallback, useEffect, useState } from "react";
import { CloudinaryUpload, type MediaPurpose } from "@/components/media/cloudinary-upload";

export interface StudioImage {
  id: string;
  secure_url: string;
  alt_text?: string | null;
  purpose?: string;
}

async function loadImages(query: string, signal?: AbortSignal): Promise<StudioImage[]> {
  const response = await fetch("/api/media/library" + query, { cache: "no-store", signal });
  const data = await response.json();
  if (!response.ok || !Array.isArray(data.assets)) throw Error(data?.error?.message || "Could not load your images.");
  return data.assets;
}

function mergeImages(current: StudioImage[], page: StudioImage[]) {
  const known = new Set(current.map(image => image.id));
  return [...current, ...page.filter(image => !known.has(image.id))];
}

export function useStudioImages() {
  const [assets, setAssets] = useState<StudioImage[]>([]);
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [requested, setRequested] = useState("");
  const [nextPage, setNextPage] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [uploads, setUploads] = useState(0);
  const onBusyChange = useCallback((busy: boolean) => setUploads(count => Math.max(0, count + (busy ? 1 : -1))), []);
  useEffect(() => {
    const controller = new AbortController();
    const assetId = new URLSearchParams(window.location.search).get("asset");
    loadImages("", controller.signal).then(async page => {
      const selected = assetId && !page.some(asset => asset.id === assetId)
        ? await loadImages("?id=" + encodeURIComponent(assetId), controller.signal) : [];
      if (controller.signal.aborted) return;
      setAssets(current => mergeImages(mergeImages(page, selected), current));
      setRequested(assetId || "");
      setNextPage(page.length === 100 ? page.length : null);
      setError("");
    }).catch((err) => { if (!controller.signal.aborted) setError(err.message || "Could not load your images."); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [refresh]);
  async function loadMore() {
    if (nextPage === null || loading) return;
    setLoading(true);
    try {
      const page = await loadImages("?offset=" + nextPage);
      setAssets(current => mergeImages(current, page));
      setNextPage(page.length === 100 ? nextPage + page.length : null);
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load more images.");
    } finally { setLoading(false); }
  }
  return { assets, error, requested, loading, loadMore, hasMore: nextPage !== null, uploading: uploads > 0, onBusyChange,
    refresh: () => { setLoading(true); setRefresh(n => n + 1); },
    remember: (image: StudioImage) => setAssets(items => [image, ...items.filter(item => item.id !== image.id)]) };
}

export function StudioMediaPicker({ label, purpose, library, value, onChange }: {
  label: string; purpose: MediaPurpose; library: ReturnType<typeof useStudioImages>;
  value?: string | null; onChange: (asset: StudioImage | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const images = library.assets.filter(asset => asset.purpose === purpose);
  return <div className="space-y-2 text-xs">
    <div className="flex flex-wrap items-center gap-2">
      <CloudinaryUpload purpose={purpose} resourceType="image" compact onBusyChange={library.onBusyChange} onUploaded={(asset) => { library.remember(asset); onChange(asset); }} />
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="rounded border px-2.5 py-2 font-semibold">Choose {label} from library</button>
      {images.some(asset => asset.id === library.requested && asset.id !== value) && <button type="button" className="rounded border border-[#ba5639] px-2.5 py-2 font-semibold text-[#89391e]" onClick={() => onChange(images.find(asset => asset.id === library.requested)!)}>Place selected image here</button>}
      {value && <button type="button" onClick={() => onChange(null)} className="underline">Remove {label}</button>}
    </div>
    {open && <div>
      {library.error ? <p role="alert">{library.error} <button type="button" onClick={library.refresh} className="underline">Retry</button></p> :
      <div className="grid max-h-56 grid-cols-3 gap-2 overflow-y-auto p-1">
        {images.map(asset => <button key={asset.id} type="button" aria-pressed={value === asset.id}
          aria-label={'Select ' + (asset.alt_text || asset.purpose || "image") + ' ' + asset.id.slice(-5)}
          className="overflow-hidden rounded border-2 aria-pressed:border-[#be5232]" onClick={() => { onChange(asset); setOpen(false); }}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={asset.secure_url} alt={asset.alt_text || ""} loading="lazy" className="aspect-square w-full object-cover"/>
        </button>)}
        {images.length === 0 && <p className="col-span-full">{library.loading ? "Loading images…" : library.hasMore ? "Load more to find earlier images." : "No images uploaded for this placement yet."}</p>}
        {library.hasMore && <button type="button" disabled={library.loading} className="col-span-full py-2 font-semibold underline" onClick={() => void library.loadMore()}>{library.loading ? "Loading…" : "Load more images"}</button>}
      </div>}
    </div>}
  </div>;
}
