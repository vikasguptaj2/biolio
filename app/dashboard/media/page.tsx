import Link from "next/link";
import { getMediaLibrary } from "@/lib/server/media/library";
import { requireWorkspaceAccess } from "@/lib/server/http/guard";
import { getSessionContext } from "@/lib/supabase/server";
import { MediaLibraryUploader } from "@/components/media/media-library-uploader";
import { MediaLibraryGrid } from "@/components/media/media-library-grid";

export const instant = false;

export default async function MediaLibraryPage({
  searchParams,
}: {
  searchParams: Promise<{ page?: string }>;
}) {
  const ctx = await getSessionContext();
  if (!ctx.bioWorkspace) {
    return (
      <div className="mx-auto max-w-3xl px-5 py-10">
        <section className="rounded-2xl border border-[#ddd4c8] bg-[#fffdf8] p-8 space-y-4">
          <h1 className="font-editorial text-3xl font-bold text-[#211b29]">Media library requires a personal BioLink workspace</h1>
          <p className="text-sm text-[#655d68]">
            You currently belong to an InstaDM team workspace without a claimed BioLink handle.
          </p>
          <div className="flex flex-wrap gap-3">
            <Link href="/onboarding" className="rounded-lg bg-[#211b29] px-4 py-2 text-sm font-bold text-white">
              Claim BioLink handle
            </Link>
            <Link href="/dashboard/automation" className="rounded-lg border border-[#d6ccbe] bg-white px-4 py-2 text-sm font-bold text-[#211b29]">
              Go to InstaDM
            </Link>
          </div>
        </section>
      </div>
    );
  }
  const { workspaceId } = await requireWorkspaceAccess({ minRole: "editor", module: "bio" });
  const page = Math.max(1, Math.min(10000, Number.parseInt((await searchParams).page || "1") || 1));
  const assets = await getMediaLibrary(workspaceId, (page - 1) * 100);

  return (
    <div className="mx-auto max-w-6xl space-y-8 px-4 py-6 sm:px-6 lg:p-10">
      <header className="grid gap-6 border-b border-[#d8cdc0] pb-6 md:grid-cols-[1fr_auto] md:items-end">
        <div>
          <h1 className="font-editorial text-4xl">Media library</h1>
          <p className="mt-3 max-w-lg text-sm leading-6">
            Save an image here, then choose where it appears in your portfolio. Unused images can be removed safely; images attached to your draft or published site stay protected.
          </p>
        </div>
        <MediaLibraryUploader />
      </header>
      <MediaLibraryGrid assets={assets} page={page} />
      <nav aria-label="Media pages" className="flex gap-6 font-semibold">
        {page > 1 && <Link href={"?page=" + (page - 1)}>Previous images</Link>}
        {assets.length === 100 && <Link href={"?page=" + (page + 1)}>More images</Link>}
      </nav>
    </div>
  );
}
