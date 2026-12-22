import { describe, expect, it } from "vitest";
import { DEFAULT_SLIDES_CHECKLIST, REDACTED, STATS_FRAMING, buildQuoteCardSvg, clipProblems, clipsValid, dollarsToCents, formatStatsTrend, mergeChecklist, outcomeTotals, redactText, slidesReadiness, wrapLines, xmlEscape, type Clip } from "@/lib/phase2-client";

describe("redactText", () => {
  it("redacts emails, phones and dollar amounts and counts them", () => {
    const r = redactText("Mail jane.doe@acme.com or call +1 (415) 555-0132. Fee was $2,500 and $1.5k extra.");
    expect(r.text).not.toMatch(/@acme|555|2,500|1\.5k/);
    expect(r.count).toBe(4);
    expect(r.text).toContain(REDACTED);
  });
  it("redacts custom names case-insensitively, longest first, on word boundaries", () => {
    const r = redactText("Acme Corp hired Jane Doe. ACME corp paid; Janet stayed.", { custom: ["Acme", "Acme Corp", "Jane Doe"], emails: false, phones: false, amounts: false });
    expect(r.text).toBe(`${REDACTED} hired ${REDACTED}. ${REDACTED} paid; Janet stayed.`);
    expect(r.count).toBe(3);
  });
  it("respects toggles and leaves plain text alone", () => {
    expect(redactText("a@b.co costs $5", { emails: false, amounts: true, phones: false }).text).toBe(`a@b.co costs ${REDACTED}`);
    expect(redactText("Nothing sensitive here, 2024 was fine.")).toEqual({ text: "Nothing sensitive here, 2024 was fine.", count: 0 });
  });
  it("treats regex characters in custom terms literally", () => {
    expect(redactText("Call C++ (v2) now", { custom: ["C++ (v2)"], emails: false, phones: false, amounts: false }).count).toBe(1);
  });
});

describe("buildQuoteCardSvg", () => {
  it("is a 1200x630 card with the TEDx footer", () => {
    const s = buildQuoteCardSvg({ text: "Courage is a habit", attribution: "A. Speaker" });
    expect(s).toContain('viewBox="0 0 1200 630"'); expect(s).toContain("independently organized TEDx event"); expect(s).toContain("A. Speaker");
  });
  it("escapes XML so quotes cannot inject markup", () => {
    const s = buildQuoteCardSvg({ text: `<script>alert("x")</script> & 'y'`, attribution: `"><img onerror=1>` });
    expect(s).not.toContain("<script>"); expect(s).not.toContain("<img"); expect(s).toContain("&lt;script&gt;"); expect(s).toContain("&amp;");
  });
  it("wraps long text and truncates with an ellipsis", () => {
    const lines = wrapLines("word ".repeat(200), 34, 6); expect(lines).toHaveLength(6); expect(lines[5].endsWith("…")).toBe(true);
    expect(xmlEscape(`&<>"'`)).toBe("&amp;&lt;&gt;&quot;&#39;");
  });
});

describe("slides checklist", () => {
  it("ships 8 to 10 default checks covering logos, licensing and 16:9", () => {
    expect(DEFAULT_SLIDES_CHECKLIST.length).toBeGreaterThanOrEqual(8); expect(DEFAULT_SLIDES_CHECKLIST.length).toBeLessThanOrEqual(10);
    const all = DEFAULT_SLIDES_CHECKLIST.map((i) => i.label).join(" ");
    expect(all).toMatch(/TEDx logos/); expect(all).toMatch(/licensed/); expect(all).toMatch(/16:9/); expect(all).toMatch(/Backup PDF/);
    expect(new Set(DEFAULT_SLIDES_CHECKLIST.map((i) => i.id)).size).toBe(DEFAULT_SLIDES_CHECKLIST.length);
  });
  it("computes readiness", () => {
    const items = mergeChecklist(null); expect(slidesReadiness(items)).toMatchObject({ done: 0, percent: 0, ready: false });
    const half = items.map((i, k) => ({ ...i, checked: k < 5 })); expect(slidesReadiness(half)).toMatchObject({ done: 5, total: items.length, percent: 50 });
    expect(slidesReadiness(items.map((i) => ({ ...i, checked: true }))).ready).toBe(true);
    expect(slidesReadiness([])).toEqual({ done: 0, total: 0, percent: 0, ready: false });
  });
});

describe("talk stats trend", () => {
  it("computes deltas on sorted rows and a growth summary", () => {
    const t = formatStatsTrend([{ on_date: "2026-02-01", views: 1500 }, { on_date: "2026-01-01", views: 1000, likes: 10 }, { on_date: "2026-03-01", views: null }]);
    expect(t.rows.map((r) => r.on_date)).toEqual(["2026-01-01", "2026-02-01", "2026-03-01"]);
    expect(t.rows[0].viewsDelta).toBeNull(); expect(t.rows[1].viewsDelta).toBe(500); expect(t.rows[2].viewsDelta).toBeNull();
    expect(t.summary).toContain("+500 views"); expect(t.summary).toContain("+50%");
    expect(t.bars[1].pct).toBe(100); expect(t.bars[0].pct).toBe(67);
  });
  it("handles empty and single readings and keeps honest framing", () => {
    expect(formatStatsTrend([]).summary).toMatch(/No stats/); expect(formatStatsTrend([{ on_date: "2026-01-01", views: 12 }]).summary).toMatch(/12 views/);
    expect(STATS_FRAMING).toContain("low thousands to low hundreds of thousands"); expect(formatStatsTrend([]).framing).toBe(STATS_FRAMING);
  });
});

describe("outcome totals", () => {
  it("counts by kind and sums booking and fee revenue only", () => {
    const t = outcomeTotals([
      { id: "1", kind: "inquiry" }, { id: "2", kind: "booking", amount_cents: 250000 }, { id: "3", kind: "fee_change", amount_cents: 50050 },
      { id: "4", kind: "press", amount_cents: 99900 }, { id: "5", kind: "booking", amount_cents: null },
    ]);
    expect(t.total).toBe(5); expect(t.byKind).toMatchObject({ inquiry: 1, booking: 2, fee_change: 1, press: 1, book_note: 0 });
    expect(t.revenueCents).toBe(300050); expect(t.revenueLabel).toBe("$3,000.50");
    expect(outcomeTotals([]).revenueLabel).toBe("$0");
  });
  it("parses dollar input to cents", () => { expect(dollarsToCents("$2,500")).toBe(250000); expect(dollarsToCents("12.34")).toBe(1234); expect(dollarsToCents("abc")).toBeNull(); expect(dollarsToCents("")).toBeNull(); });
});

describe("clip cap", () => {
  const base: Clip = { title: "T", start_cue: "", end_cue: "", duration_seconds: 60, hook: "", quotable_line: "", post_text: "" };
  it("allows up to 60s and rejects more", () => {
    expect(clipProblems(base)).toEqual([]); expect(clipProblems({ ...base, duration_seconds: 61 })[0]).toMatch(/60-second/);
    expect(clipsValid([base, { ...base, duration_seconds: 75 }])).toBe(false);
  });
});
