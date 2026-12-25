"use client";
import { useEffect } from "react";

// What a member sees when a page fails. Plain words, their work is safe, one way forward. The failure is
// reported as three short facts (message, page path, digest) so it can be fixed.
export function ErrorScreen({ error, reset, bare = false }: { error: Error & { digest?: string }; reset: () => void; bare?: boolean }) {
  useEffect(() => {
    try {
      void fetch("/api/client-error", { method: "POST", headers: { "content-type": "application/json" }, keepalive: true,
        body: JSON.stringify({ message: error?.name ? `${error.name}: ${error.message}`.slice(0, 200) : "unknown error", digest: error?.digest ?? "", path: window.location.pathname }) });
    } catch { /* nothing more to do */ }
  }, [error]);
  const box: React.CSSProperties = { maxWidth: 560, margin: "0 auto", padding: "64px 16px", fontFamily: bare ? "system-ui, sans-serif" : undefined };
  return (
    <main style={box}>
      <h1 className="t-page-title" style={bare ? { fontSize: "1.5rem" } : undefined}>That page did not load</h1>
      <p className="t-body" style={{ marginTop: 12 }}>Something went wrong on our side. Your work is saved; nothing you wrote is lost.</p>
      <p style={{ marginTop: 20, display: "flex", gap: 12, flexWrap: "wrap" }}>
        <button type="button" onClick={() => reset()} style={{ minHeight: 44, padding: "0 16px", borderRadius: 8, border: "1px solid currentColor", background: "transparent", color: "inherit", cursor: "pointer" }}>Try again</button>
        <a href="/today" style={{ minHeight: 44, display: "inline-flex", alignItems: "center", textDecoration: "underline" }}>Back to Today</a>
      </p>
      {error?.digest ? <p className="t-metadata" style={{ marginTop: 24, opacity: 0.7 }}>If you write to us about this, mention reference {error.digest}.</p> : null}
    </main>
  );
}
