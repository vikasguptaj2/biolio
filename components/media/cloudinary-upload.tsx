"use client";

import { useRef, useState } from "react";
import { ImagePlus, Loader2 } from "lucide-react";

export type MediaPurpose = "avatar" | "cover" | "gallery" | "blog_cover" | "collab_logo";
export type MediaResourceType = "image";

interface SignedUpload {
  deliveryType: "authenticated";
  timestamp: number;
  signature: string;
  apiKey: string;
  cloudName: string;
  folder: string;
  publicId: string;
  overwrite: false;
  resourceType: MediaResourceType;
  allowedFormats: string;
  maxBytes: number;
}

export interface UploadedMedia {
  id: string;
  secure_url: string;
  purpose: MediaPurpose;
  resource_type: MediaResourceType;
  format: string;
  bytes: number;
  width: number | null;
  height: number | null;
}

type Progress = (label: string) => void;
const uploadedFiles = new WeakMap<File, { purpose: MediaPurpose; publicId: string }>();

async function transfer(file: File, purpose: MediaPurpose, resourceType: MediaResourceType, progress?: Progress) {
  progress?.("Preparing upload…");
  const signResponse = await fetch("/api/media/cloudinary/sign", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ purpose, resourceType }),
  });
  const signData = await signResponse.json();
  if (!signResponse.ok || !signData?.ok) {
    throw new Error(signData?.error?.message || "Could not prepare secure upload.");
  }
  const signed = signData as SignedUpload;
  if (!signed.cloudName || !signed.signature || signed.maxBytes < file.size) {
    throw new Error("Upload configuration is incomplete or the file is too large.");
  }

  const form = new FormData();
  form.append("file", file);
  form.append("type", signed.deliveryType);
  form.append("api_key", signed.apiKey);
  form.append("timestamp", String(signed.timestamp));
  form.append("signature", signed.signature);
  form.append("folder", signed.folder);
  form.append("public_id", signed.publicId);
  form.append("overwrite", "false");
  form.append("allowed_formats", signed.allowedFormats);

  progress?.("Uploading image…");
  const uploadResponse = await fetch(
    `https://api.cloudinary.com/v1_1/${encodeURIComponent(signed.cloudName)}/${signed.resourceType}/upload`,
    { method: "POST", body: form },
  );
  const cloudinaryData = await uploadResponse.json();
  if (!uploadResponse.ok || typeof cloudinaryData?.public_id !== "string") {
    throw new Error(cloudinaryData?.error?.message || "Cloudinary upload failed.");
  }

  return cloudinaryData.public_id as string;
}

export async function uploadCloudinaryAsset(file: File, purpose: MediaPurpose, resourceType: MediaResourceType, progress?: Progress, altText = ""): Promise<UploadedMedia> {
  if (!["image/jpeg","image/png","image/webp","image/avif"].includes(file.type) || file.size <= 0 || file.size > 10 * 1024 * 1024) {
    throw new Error("Choose a JPG, PNG, WebP or AVIF image up to 10 MB.");
  }
  const saved = uploadedFiles.get(file);
  const publicId = saved?.purpose === purpose ? saved.publicId : await transfer(file, purpose, resourceType, progress);
  uploadedFiles.set(file, { purpose, publicId });
  progress?.("Verifying image…");
  const finalizeResponse = await fetch("/api/media/cloudinary/finalize", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      purpose,
      resourceType, cloudinaryPublicId: publicId, altText,
    }),
  });
  const finalizeData = await finalizeResponse.json();
  if (!finalizeResponse.ok || !finalizeData?.mediaAsset) {
    throw new Error(finalizeData?.error?.message || "Upload verification could not be completed.");
  }
  uploadedFiles.delete(file);
  return finalizeData.mediaAsset as UploadedMedia;
}

export function CloudinaryUpload({
  purpose = "gallery",
  resourceType = "image",
  onBusyChange,
  altText = "",
  onUploaded,
  compact = false,
}: {
  purpose?: MediaPurpose;
  resourceType?: MediaResourceType;
  onBusyChange?: (busy: boolean) => void;
  altText?: string;
  onUploaded?: (asset: UploadedMedia) => void;
  compact?: boolean;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  const [retryFile, setRetryFile] = useState<File | null>(null);
  async function upload(file: File) {
    onBusyChange?.(true);
    setRetryFile(null);
    setMessage("");
    setBusy(true);
    try {
      const asset = await uploadCloudinaryAsset(file, purpose, resourceType, setMessage, altText);
      setMessage("Upload complete.");
      onUploaded?.(asset);
    } catch (error) {
      setRetryFile(uploadedFiles.has(file) ? file : null);
      setMessage(error instanceof Error ? error.message : "Upload failed. Please try again.");
    } finally {
      setBusy(false);
      onBusyChange?.(false);
      if (inputRef.current) inputRef.current.value = "";
    }
  }

  return (
    <div className="space-y-1.5">
      <input
        ref={inputRef}
        type="file"
        accept="image/jpeg,image/png,image/webp,image/avif"
        className="sr-only"
        disabled={busy}
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          if (file) void upload(file);
        }}
      />
      <button
        type="button"
        disabled={busy}
        onClick={() => inputRef.current?.click()}
        className={`inline-flex items-center justify-center gap-2 rounded-lg border border-[#e5dcd1] bg-white text-xs font-bold text-[#211b29] transition-colors hover:border-[#f36b3f] disabled:cursor-wait disabled:opacity-60 ${compact ? "px-2.5 py-1.5" : "px-4 py-2.5"}`}
      >
        {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ImagePlus className="h-3.5 w-3.5 text-[#f36b3f]" />}
        {busy ? "Uploading securely…" : "Upload image"}
      </button>
      {retryFile && !busy && <button type="button" className="ml-2 text-xs font-semibold underline" onClick={() => void upload(retryFile)}>Retry verification</button>}
      {message && <p role="status" className="text-[11px] text-[#7c727e]">{message}</p>}
    </div>
  );
}
