"use client";

export default function GlobalError({
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <html lang="en">
      <body style={{ backgroundColor: "#f4efe7", color: "#211b29", fontFamily: "sans-serif", margin: 0 }}>
        <main style={{ minHeight: "100vh", display: "flex", alignItems: "center", justifyContent: "center", padding: "24px" }}>
          <div style={{ maxWidth: "420px", width: "100%", background: "#fffdf8", border: "1px solid #e5dcd1", borderRadius: "16px", padding: "32px", textAlign: "center" }}>
            <h1 style={{ margin: 0, fontSize: "24px" }}>Unexpected application error</h1>
            <p style={{ marginTop: "10px", fontSize: "14px", color: "#7c727e" }}>
              Biolio could not complete this request. Reload the page to continue.
            </p>
            <button
              type="button"
              onClick={reset}
              style={{ marginTop: "18px", background: "#211b29", color: "#fff", border: "none", borderRadius: "10px", padding: "10px 18px", fontWeight: 700, cursor: "pointer" }}
            >
              Reload
            </button>
          </div>
        </main>
      </body>
    </html>
  );
}
