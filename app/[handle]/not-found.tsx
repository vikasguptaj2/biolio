import Link from "next/link";

export default function PublicBioNotFound() {
  return (
    <main className="flex min-h-screen items-center justify-center bg-[#fffdf8] px-6 py-16 text-[#211b29]">
      <div className="w-full max-w-md rounded-2xl border border-[#e5dcd1] bg-[#f8f4ed] p-8 text-center">
        <p className="font-display text-2xl font-extrabold tracking-tight">
          biolio<span className="text-[#f36b3f]">.</span>
        </p>
        <h1 className="mt-4 font-editorial text-3xl font-semibold">Creator page unavailable</h1>
        <p className="mt-2 text-sm text-[#7c727e]">
          This Biolio handle has not been published yet or is currently unavailable.
        </p>
        <div className="mt-6 flex flex-wrap justify-center gap-3">
          <Link href="/" className="rounded-xl bg-[#211b29] px-5 py-2.5 text-xs font-bold text-white hover:bg-[#3a3040]">
            Explore Biolio
          </Link>
          <Link href="/signup" className="rounded-xl border border-[#d8cec2] bg-white px-5 py-2.5 text-xs font-bold text-[#211b29] hover:bg-[#faf6f0]">
            Claim this handle
          </Link>
        </div>
      </div>
    </main>
  );
}
