"use client";
import { useEffect, useMemo, useState, useTransition } from "react";
import { Button, Card, cx } from "@onebigtalk/ui";
import { OUTCOME_KINDS, dollarsToCents, formatDollars, formatStatsTrend, outcomeTotals, postAmplify, shortDate, type OutcomeKind, type OutcomeRow, type StatRow } from "@/lib/phase2-client";
import { GENERIC_ERROR } from "@/lib/ui/copy";
import { MsgBanner, Notice, PageHead, inputClass, taClass, type Msg } from "./shared";

// F4.8 Talk stats and F4.13 Outcome capture. Numbers are logged by hand from the official video page.
const n = (v: number | null | undefined) => (v == null ? "–" : v.toLocaleString("en-US"));
const d = (v: number | null) => (v == null ? "–" : `${v >= 0 ? "+" : "−"}${Math.abs(v).toLocaleString("en-US")}`);
const kindLabel = (k: string) => OUTCOME_KINDS.find((x) => x.key === k)?.label ?? k;

export function StatsOutcomes({ talkId, sourceUrl, todayIso, initialStats, initialOutcomes }: { talkId: string; sourceUrl: string | null; todayIso: string; initialStats: StatRow[]; initialOutcomes: OutcomeRow[] }) {
  const [msg, setMsg] = useState<Msg>(null); const [ok, setOk] = useState<string | null>(null); const [pending, start] = useTransition();
  const [stats, setStats] = useState<StatRow[]>(initialStats); const [outcomes, setOutcomes] = useState<OutcomeRow[]>(initialOutcomes);
  const [url, setUrl] = useState(sourceUrl ?? "");
  const [form, setForm] = useState({ on_date: todayIso, views: "", likes: "", comments: "" });
  const [of, setOf] = useState<{ kind: OutcomeKind; note: string; amount: string; consent: boolean; occurred_at: string }>({ kind: "inquiry", note: "", amount: "", consent: false, occurred_at: todayIso });
  useEffect(() => { const now = new Date(); const localDay = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`; setOf((current) => current.occurred_at === todayIso ? { ...current, occurred_at: localDay } : current); }, [todayIso]);
  const fail = (r: { code?: string; message?: string }) => setMsg({ code: r.code ?? "ERROR", message: r.message ?? GENERIC_ERROR });
  const run = (fn: () => Promise<void>) => { setMsg(null); setOk(null); start(fn); };
  const trend = useMemo(() => formatStatsTrend(stats), [stats]);
  const totals = useMemo(() => outcomeTotals(outcomes), [outcomes]);
  const parseCount = (s: string, label: string): { ok: true; value: number | null } | { ok: false; message: string } => {
    const trimmed = s.trim();
    if (trimmed === "") return { ok: true, value: null };
    if (!/^\d+$/.test(trimmed)) return { ok: false, message: `Enter ${label} as a whole number (no commas, decimals or text).` };
    const value = Number(trimmed);
    if (!Number.isSafeInteger(value) || value < 0) return { ok: false, message: `Enter ${label} as a valid non-negative whole number.` };
    return { ok: true, value };
  };

  const logStat = () => run(async () => {
    const views = parseCount(form.views, "views");
    if (!views.ok) return fail({ code: "INVALID", message: views.message });
    const likes = parseCount(form.likes, "likes");
    if (!likes.ok) return fail({ code: "INVALID", message: likes.message });
    const comments = parseCount(form.comments, "comments");
    if (!comments.ok) return fail({ code: "INVALID", message: comments.message });
    if (views.value == null && likes.value == null && comments.value == null) return fail({ message: "Enter at least one number (views, likes or comments) for this reading." });
    const row = { on_date: form.on_date, views: views.value, likes: likes.value, comments: comments.value, source_url: url.trim() || null };
    const r = await postAmplify("talk_stat", talkId, row); if (!r.ok) return fail(r);
    setStats((s) => [...s.filter((x) => x.on_date !== row.on_date), { on_date: row.on_date, views: row.views, likes: row.likes, comments: row.comments }]); setOk("Reading logged.");
  });
  const delStat = (on_date: string) => window.confirm(`Remove the reading for ${shortDate(on_date)}? This cannot be undone.`) && run(async () => { const r = await postAmplify("talk_stat_delete", talkId, { on_date }); if (!r.ok) return fail(r); setStats((s) => s.filter((x) => x.on_date !== on_date)); });
  const addOutcome = () => run(async () => {
    const cents = of.amount.trim() ? dollarsToCents(of.amount) : null;
    if (of.amount.trim() && cents == null) return setMsg({ code: "INVALID", message: "Enter the amount as a number of dollars, like 2500." });
    const payload = { kind: of.kind, note: of.note, amount_cents: cents, consent_to_share: of.consent, occurred_at: of.occurred_at || null };
    const r = await postAmplify("outcome", talkId, payload); if (!r.ok) return fail(r);
    const id = (r.data?.id ?? r.data?.row?.id ?? `tmp-${Date.now()}`) as string;
    setOutcomes((o) => [{ id, ...payload }, ...o]); setOf((x) => ({ ...x, note: "", amount: "", consent: false })); setOk("Outcome saved.");
  });
  const delOutcome = (id: string) => window.confirm("Delete this outcome? This cannot be undone.") && run(async () => { const r = await postAmplify("outcome_delete", talkId, { id }); if (!r.ok) return fail(r); setOutcomes((o) => o.filter((x) => x.id !== id)); });

  const th = "px-2 py-2 text-right t-metadata font-medium text-[var(--text-muted)]";
  const td = "px-2 py-2 text-right tabular t-compact";
  return (
    <div className="flex flex-col gap-4" aria-busy={pending || undefined}>
      <PageHead title="Stats & Outcomes">Log what the official video does and what the talk leads to. This is private to you unless you tick consent to share an outcome.</PageHead>
      <MsgBanner msg={msg} what="Stats and outcomes" onClear={() => setMsg(null)} />
      <Notice text={ok} />

      <Card className="flex flex-col gap-3">
        <h2 className="t-section">Talk stats</h2>
        <p className="t-compact text-[var(--text-secondary)]">{trend.framing}</p>
        <label className="flex flex-col t-metadata">Stats source URL (optional)<input inputMode="url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://www.youtube.com/watch?v=..." className={inputClass} /></label>
        <form className="grid grid-cols-2 gap-2 sm:grid-cols-5 sm:items-end" onSubmit={(e) => { e.preventDefault(); logStat(); }}>
          <label className="col-span-2 flex flex-col t-metadata sm:col-span-1">Date<input type="date" value={form.on_date} onChange={(e) => setForm({ ...form, on_date: e.target.value })} className={inputClass} required /></label>
          {(["views", "likes", "comments"] as const).map((k) => <label key={k} className="flex flex-col t-metadata capitalize">{k}<input type="number" min={0} inputMode="numeric" value={form[k]} onChange={(e) => setForm({ ...form, [k]: e.target.value })} className={inputClass} /></label>)}
          <Button type="submit" loading={pending}>Log reading</Button>
        </form>
        <p className="t-compact" aria-live="polite">{trend.summary}</p>
        {trend.bars.length > 0 && (
          <div role="img" aria-label="Views over time" className="flex h-24 items-end gap-1 rounded-[var(--radius)] bg-[var(--surface-2)] p-2">
            {trend.bars.map((b) => <div key={b.on_date} title={`${shortDate(b.on_date)}: ${n(b.views)} views`} className="min-w-1 flex-1 rounded-t bg-[var(--accent-solid)]" style={{ height: `${Math.max(b.pct, 3)}%` }} />)}
          </div>
        )}
        {trend.rows.length > 0 && (
          <div className="relative -mx-2 overflow-x-auto"><table className="w-full min-w-[480px]">
            <thead><tr><th className={cx(th, "text-left")} scope="col">Date</th><th className={th} scope="col">Views</th><th className={th} scope="col">Change</th><th className={th} scope="col">Likes</th><th className={th} scope="col">Comments</th><th className={th}><span className="sr-only">Remove</span></th></tr></thead>
            <tbody>{[...trend.rows].reverse().map((r) => (
              <tr key={r.on_date} className="border-t border-[var(--border-subtle)]">
                <th scope="row" className="px-2 py-2 text-left t-compact font-normal">{shortDate(r.on_date)}</th>
                <td className={td}>{n(r.views)}</td><td className={cx(td, "text-[var(--text-secondary)]")}>{d(r.viewsDelta)}</td><td className={td}>{n(r.likes)}</td><td className={td}>{n(r.comments)}</td>
                <td className="px-1 text-right"><Button size="sm" variant="ghost" className="min-h-11" aria-label={`Remove reading for ${shortDate(r.on_date)}`} onClick={() => delStat(r.on_date)}>Remove</Button></td>
              </tr>))}</tbody>
          </table></div>
        )}
      </Card>

      <Card className="flex flex-col gap-3">
        <h2 className="t-section">Outcomes</h2>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          <div className="rounded-[var(--radius)] bg-[var(--surface-2)] p-3"><p className="t-metadata text-[var(--text-muted)]">Logged</p><p className="t-title tabular">{totals.total}</p></div>
          <div className="rounded-[var(--radius)] bg-[var(--surface-2)] p-3"><p className="t-metadata text-[var(--text-muted)]">Inquiries</p><p className="t-title tabular">{totals.byKind.inquiry}</p></div>
          <div className="rounded-[var(--radius)] bg-[var(--surface-2)] p-3"><p className="t-metadata text-[var(--text-muted)]">Bookings</p><p className="t-title tabular">{totals.byKind.booking}</p></div>
          <div className="rounded-[var(--radius)] bg-[var(--surface-2)] p-3"><p className="t-metadata text-[var(--text-muted)]">Booked / fee revenue</p><p className="t-title tabular">{totals.revenueLabel}</p></div>
        </div>
        <form className="grid grid-cols-1 gap-2 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); addOutcome(); }}>
          <label className="flex flex-col t-metadata">Kind<select value={of.kind} onChange={(e) => setOf({ ...of, kind: e.target.value as OutcomeKind })} className={inputClass}>{OUTCOME_KINDS.map((k) => <option key={k.key} value={k.key}>{k.label}</option>)}</select></label>
          <label className="flex flex-col t-metadata">Date<input type="date" value={of.occurred_at} onChange={(e) => setOf({ ...of, occurred_at: e.target.value })} className={inputClass} /></label>
          <label className="flex flex-col t-metadata sm:col-span-2">Note<textarea value={of.note} rows={2} onChange={(e) => setOf({ ...of, note: e.target.value })} className={taClass} required /></label>
          <label className="flex flex-col t-metadata">Amount in dollars (optional)<input inputMode="decimal" value={of.amount} placeholder="2500" onChange={(e) => setOf({ ...of, amount: e.target.value })} className={inputClass} /></label>
          <label className="flex min-h-11 items-center gap-2 t-compact"><input type="checkbox" className="h-5 w-5" checked={of.consent} onChange={(e) => setOf({ ...of, consent: e.target.checked })} />OK to share this anonymously as a member result</label>
          <div className="sm:col-span-2"><Button type="submit" loading={pending} disabled={!of.note.trim()}>Add outcome</Button></div>
        </form>
        {outcomes.length === 0 ? <p className="t-compact text-[var(--text-secondary)]">Nothing logged yet. Enquiries, bookings and press all count.</p> : (
          <ul className="flex flex-col gap-2">{outcomes.map((o) => (
            <li key={o.id} className="flex flex-wrap items-start justify-between gap-2 rounded-[var(--radius)] border border-[var(--border-subtle)] p-3">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2"><span className="t-metadata rounded-full bg-[var(--surface-2)] px-2 py-1">{kindLabel(o.kind)}</span>
                  {typeof o.amount_cents === "number" && <span className="t-compact tabular font-medium">{formatDollars(o.amount_cents)}</span>}
                  {o.occurred_at && <span className="t-metadata text-[var(--text-muted)]">{shortDate(String(o.occurred_at).slice(0, 10))}</span>}
                  <span className="t-metadata text-[var(--text-muted)]">{o.consent_to_share ? "Shareable" : "Private"}</span></div>
                <p className="t-compact mt-1 break-words">{o.note}</p>
              </div>
              <Button size="sm" variant="ghost" className="min-h-11" aria-label={`Delete ${kindLabel(o.kind)} outcome`} onClick={() => delOutcome(o.id)}>Delete</Button>
            </li>))}</ul>
        )}
      </Card>
    </div>
  );
}
