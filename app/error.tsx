"use client";

import Link from "next/link";

export default function AppError({
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <main className="flex min-h-screen items-center justify-center bg-[#f4efe7] px-6 py-16 text-[#211b29]">
      <div className="w-full max-w-md rounded-2xl border border-[#e5dcd1] bg-[#fffdf8] p-8 text-center shadow-sm">
        <h1 className="font-editorial text-2xl font-semibold">Something went wrong</h1>
        <p className="mt-2 text-sm text-[#7c727e]">
          Biolio encountered a temporary issue loading this page. Try refreshing in a moment.
        </p>
        <div className="mt-6 flex flex-wrap justify-center gap-3">
          <button
            type="button"
            onClick={reset}
            className="rounded-xl bg-[#211b29] px-5 py-2.5 text-xs font-bold text-white hover:bg-[#3a3040]"
          >
            Try again
          </button>
          <Link href="/" className="rounded-xl border border-[#e5dcd1] bg-white px-5 py-2.5 text-xs font-bold text-[#211b29]">
            Home
          </Link>
        </div>
      </div>
    </main>
  );
}
