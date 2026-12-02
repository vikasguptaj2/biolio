"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { CloudinaryUpload, type MediaPurpose } from "./cloudinary-upload";

export function MediaLibraryUploader() {
  const router = useRouter();
  const [purpose,setPurpose] = useState<MediaPurpose>("gallery");
  const [description,setDescription] = useState("");
  const [busy,setBusy] = useState(false);
  return <div className="grid gap-2 rounded-xl border border-[#d7cbc2] bg-white p-4 sm:max-w-80">
    <label className="text-xs font-semibold">Image placement<select value={purpose} disabled={busy} onChange={e=>setPurpose(e.target.value as MediaPurpose)} className="mt-1 w-full rounded border px-2 py-2">
      <option value="gallery">Project or gallery</option><option value="avatar">Profile photo</option><option value="cover">Website cover</option><option value="blog_cover">Journal</option><option value="collab_logo">Collaboration logo</option>
    </select></label>
    <label className="text-xs">Image description (optional)<input value={description} disabled={busy} maxLength={400} onChange={e=>setDescription(e.target.value)} className="mt-1 w-full rounded border px-2 py-2" /></label>
    <CloudinaryUpload key={purpose} purpose={purpose} altText={description} onBusyChange={setBusy} onUploaded={()=>{setDescription("");router.refresh();}}/>
  </div>;
}
