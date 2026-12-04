"use client";

import Link from "next/link";

export default function DashboardError({
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <div className="mx-auto my-12 max-w-md rounded-2xl border border-[#e5dcd1] bg-[#fffdf8] p-8 text-center text-[#211b29] shadow-xs">
      <h1 className="font-editorial text-2xl font-semibold">Workspace view unavailable</h1>
      <p className="mt-2 text-sm text-[#7c727e]">
        We hit a snag loading your creator workspace. Your saved content is intact.
      </p>
      <div className="mt-6 flex flex-wrap justify-center gap-3">
        <button
          type="button"
          onClick={reset}
          className="rounded-xl bg-[#211b29] px-5 py-2.5 text-xs font-bold text-white"
        >
          Retry
        </button>
        <Link href="/dashboard" className="rounded-xl border border-[#e5dcd1] bg-white px-5 py-2.5 text-xs font-bold text-[#211b29]">
          Overview
        </Link>
      </div>
    </div>
  );
}
