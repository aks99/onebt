import Link from "next/link";

export default function NotFound() {
  return (
    <main style={{ maxWidth: 560, margin: "0 auto", padding: "64px 16px" }}>
      <h1 className="t-page-title">That page is not here</h1>
      <p className="t-body" style={{ marginTop: 12 }}>The address may be mistyped, or the page may have moved.</p>
      <p style={{ marginTop: 20, display: "flex", gap: 16, flexWrap: "wrap" }}>
        <Link href="/" className="underline" style={{ minHeight: 44, display: "inline-flex", alignItems: "center" }}>Home</Link>
        <Link href="/today" className="underline" style={{ minHeight: 44, display: "inline-flex", alignItems: "center" }}>Your Today screen</Link>
        <Link href="/open-calls" className="underline" style={{ minHeight: 44, display: "inline-flex", alignItems: "center" }}>Open calls this week</Link>
      </p>
    </main>
  );
}
