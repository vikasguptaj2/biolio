"use client";

import { useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { MediaAssetDeleteButton, type MediaDeleteOutcome } from "./media-asset-delete-button";

export interface MediaLibraryCard {
  id: string;
  purpose: string;
  secure_url: string;
  format: string;
  width: number | null;
  height: number | null;
  alt_text: string;
  bytes: number;
  usage: "Used on live site" | "Used in draft" | "Unused";
}

export function MediaLibraryGrid({
  assets,
  page,
}: {
  assets: MediaLibraryCard[];
  page: number;
}) {
  const [notice, setNotice] = useState<MediaDeleteOutcome | null>(null);

  return (
    <div className="space-y-6">
      {notice && (
        <div
          role="status"
          className={
            notice.providerDeleted
              ? "rounded-xl border border-[#2d6a4f]/30 bg-[#edf6f0] px-4 py-3 text-sm text-[#1b4332]"
              : "rounded-xl border border-[#b45309]/35 bg-[#fef7e6] px-4 py-3 text-sm text-[#78350f]"
          }
        >
          <strong className="font-semibold">
            {notice.providerDeleted ? "Deleted permanently: " : "Removed from library · Storage cleanup pending: "}
          </strong>
          {notice.message}
        </div>
      )}

      {!assets.length && (
        <div className="rounded-2xl border border-dashed p-10 text-center">
          {page === 1 ? "Your uploaded images will appear here." : "You’ve reached the end of your library."}
        </div>
      )}

      <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
        {assets.map((asset) => {
          const lockReason =
            asset.usage === "Unused"
              ? null
              : asset.usage === "Used on live site"
                ? "Used on your live published site"
                : "Used in your current draft";

          return (
            <article key={asset.id} className="overflow-hidden rounded-xl border border-[#ddd2c8] bg-white">
              <div className="relative aspect-[4/3] bg-[#e9e2da]">
                <Image
                  src={asset.secure_url}
                  alt={asset.alt_text || ""}
                  fill
                  unoptimized
                  className="object-contain"
                  sizes="(min-width:1024px) 30vw, (min-width:640px) 45vw, 100vw"
                />
              </div>
              <div className="p-4">
                <div className="flex flex-wrap items-center justify-between gap-1 text-xs">
                  <strong>{asset.purpose.replaceAll("_", " ")}</strong>
                  <span>{asset.usage}</span>
                </div>
                {asset.alt_text && <p className="mt-2 text-sm">{asset.alt_text}</p>}
                <p className="mt-2 text-xs text-[#685d68]">
                  {asset.format.toUpperCase()} · {Math.ceil(asset.bytes / 1024)} KB{" "}
                  {asset.width && asset.height ? " · " + asset.width + " × " + asset.height : ""}
                </p>
                <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                  <Link
                    className="inline-flex min-h-10 items-center text-sm font-bold underline underline-offset-4"
                    href={"/dashboard/" + (asset.purpose === "blog_cover" ? "content" : "bio") + "?asset=" + asset.id}
                  >
                    Place on site ↗
                  </Link>
                  <MediaAssetDeleteButton
                    assetId={asset.id}
                    disabledReason={lockReason}
                    onResult={(outcome) => setNotice(outcome)}
                  />
                </div>
              </div>
            </article>
          );
        })}
      </div>
    </div>
  );
}
