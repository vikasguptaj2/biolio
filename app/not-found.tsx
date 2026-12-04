import Link from "next/link";

export default function GlobalNotFound() {
  return (
    <main className="flex min-h-screen items-center justify-center bg-[#f4efe7] px-6 py-16 text-[#211b29]">
      <div className="w-full max-w-md rounded-2xl border border-[#e5dcd1] bg-[#fffdf8] p-8 text-center shadow-sm">
        <p className="font-display text-2xl font-extrabold tracking-tight">
          biolio<span className="text-[#f36b3f]">.</span>
        </p>
        <h1 className="mt-4 font-editorial text-3xl font-semibold">Page not found</h1>
        <p className="mt-2 text-sm text-[#7c727e]">
          The page or creator address you requested does not exist or is no longer published.
        </p>
        <div className="mt-6 flex flex-wrap justify-center gap-3">
          <Link href="/" className="rounded-xl bg-[#211b29] px-5 py-2.5 text-xs font-bold text-white hover:bg-[#3a3040]">
            Go to Biolio Home
          </Link>
          <Link href="/signin" className="rounded-xl border border-[#e5dcd1] bg-white px-5 py-2.5 text-xs font-bold text-[#211b29] hover:bg-[#faf6f0]">
            Creator sign in
          </Link>
        </div>
      </div>
    </main>
  );
}
