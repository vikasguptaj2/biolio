export default function InstadmAutomationLoading() {
  return (
    <div
      role="status"
      aria-busy="true"
      aria-label="Loading InstaDM workspace view"
      className="space-y-6"
    >
      <span className="sr-only">Loading InstaDM workspace view...</span>
      <div className="space-y-2">
        <div className="h-8 w-56 animate-pulse rounded-xl bg-[#efe7dc]" />
        <div className="h-4 w-80 max-w-full animate-pulse rounded-lg bg-[#f4ede3]" />
      </div>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {[0, 1, 2, 3].map((idx) => (
          <div
            key={idx}
            aria-hidden="true"
            className="h-24 animate-pulse rounded-2xl border border-[#e5dcd1] bg-[#fffdf8]"
          />
        ))}
      </div>
      <div
        aria-hidden="true"
        className="h-64 animate-pulse rounded-2xl border border-[#e5dcd1] bg-[#fffdf8]"
      />
    </div>
  );
}
