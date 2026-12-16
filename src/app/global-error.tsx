"use client";

// Global error boundary — must define its own <html>/<body>.
export default function GlobalError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <html lang="en">
      <body style={{ background: "#0B0E09", color: "#F5F2E8", fontFamily: "system-ui, sans-serif", padding: 32 }}>
        <h1 style={{ fontSize: 20, marginBottom: 12 }}>PACTERRA failed to load</h1>
        <p style={{ color: "#C8CCBB", marginBottom: 20 }}>
          A critical error interrupted the application shell. Your funds and records on Stellar are unaffected.
        </p>
        <button
          onClick={reset}
          style={{
            background: "#E88A5C", color: "#141007", border: 0, borderRadius: 10,
            padding: "9px 16px", fontWeight: 600, cursor: "pointer",
          }}
        >
          Reload PACTERRA
        </button>
      </body>
    </html>
  );
}
