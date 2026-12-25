"use client";
import { useEffect, useTransition } from "react";
import { useRouter } from "next/navigation";

// What a member sees when a page fails. Plain words, their work is safe, one way forward. The failure is
// reported as three short facts (message, page path, digest) so it can be fixed.
const retryStyle: React.CSSProperties = { minHeight: 44, padding: "0 16px", borderRadius: 8, border: "1px solid currentColor", background: "transparent", color: "inherit", cursor: "pointer" };

// reset() alone shows the old server result again, so the page is asked for its data afresh with router.refresh() in
// the same transition (A1-M8). The root error page has no router, so it keeps the plain reset().
function RouterRetry({ reset }: { reset: () => void }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return <button type="button" disabled={pending} aria-busy={pending || undefined} onClick={() => start(() => { router.refresh(); reset(); })} style={retryStyle}>{pending ? "Trying again" : "Try again"}</button>;
}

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
        {bare ? <button type="button" onClick={() => reset()} style={retryStyle}>Try again</button> : <RouterRetry reset={reset} />}
        <a href="/today" style={{ minHeight: 44, display: "inline-flex", alignItems: "center", textDecoration: "underline" }}>Back to Today</a>
      </p>
      {error?.digest ? <p className="t-metadata" style={{ marginTop: 24, opacity: 0.7 }}>If you write to us about this, mention reference {error.digest}.</p> : null}
    </main>
  );
}
