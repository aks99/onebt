"use client";
import { useUnsavedWarning } from "@/components/ui/useUnsavedWarning";
import { fingerprint, savedMark } from "@/lib/ui/serverState";
import { onRadioGroupKeyDown, radioTabIndex } from "@/lib/ui/radiogroup";
import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { Button, Card, cx } from "@onebigtalk/ui";
import { DEFAULT_QUOTE_THEME, MAX_CLIP_SECONDS, QUOTE_THEMES, buildQuoteCardSvg, clipProblems, clipsValid, emptyClip, createSaveQueue, postAi, postAmplify, svgDataUrl, svgToPngBlob, type CarouselSlide, type Clip, type Quote, type QuoteThemeKey } from "@/lib/phase2-client";
import { InlineConfirm } from "@/components/ui/InlineConfirm";
import { ErrorNote } from "@/components/ui/ErrorNote";
import { GENERIC_ERROR } from "@/lib/ui/copy";
import { ComplianceNote, CopyButton, LinterNotice, MsgBanner, Notice, PageHead, inputClass, taClass, type LinterFlagItem, type Msg } from "./shared";

// F4.5 Clip Plan (cues and captions only; the member cuts with their own tools) and F4.6 Quote Cards + 7-slide carousel.
// The saved plan this editor shows. Every save and every clear names it and its revision, so the one plan is changed
// in place and a change made in another tab is never overwritten.
export interface ClipPlanRef { id: string | null; revision: number | null }
export interface ClipsQuotesProps { talkId: string; initialClips: Clip[]; initialPlan: ClipPlanRef; initialQuotes: Quote[]; initialCarousel: CarouselSlide[]; kitUpdatedAt?: string | null; scriptText: string; scriptLocked: boolean; speakerName: string }

export function ClipsQuotes(p: ClipsQuotesProps) {
  const [msg, setMsg] = useState<Msg>(null); const [ok, setOk] = useState<string | null>(null);
  const [lint, setLint] = useState<{ linterRan?: boolean; flags?: LinterFlagItem[] } | null>(null);
  const [pending, start] = useTransition();
  const [source, setSource] = useState<"script" | "paste">(p.scriptText ? "script" : "paste");
  const [pasted, setPasted] = useState("");
  const [clips, setClips] = useState<Clip[]>(p.initialClips);
  const [quotes, setQuotes] = useState<Quote[]>(p.initialQuotes);
  const [carousel, setCarousel] = useState<CarouselSlide[]>(p.initialCarousel);
  const kitQueue = useRef(createSaveQueue(p.kitUpdatedAt)).current;
  const [sel, setSel] = useState(0);
  const sourceText = source === "script" ? p.scriptText : pasted;

  const fail = (r: { code?: string; message?: string }) => setMsg({ code: r.code ?? "ERROR", message: r.message ?? GENERIC_ERROR });
  const run = (fn: () => Promise<void>) => { setMsg(null); setOk(null); start(fn); };

  const [savedClips, setSavedClips] = useState(() => fingerprint(p.initialClips));
  const [savedKit, setSavedKit] = useState(() => fingerprint({ quotes: p.initialQuotes, carousel: p.initialCarousel }));
  const clipsDirty = fingerprint(clips) !== savedClips, kitDirty = fingerprint({ quotes, carousel }) !== savedKit;
  useUnsavedWarning(clipsDirty || kitDirty);
  // The draft each Regenerate would replace: the id it came with, or a mark of the saved work the page opened with.
  const [clipsGeneration, setClipsGeneration] = useState(() => savedMark(p.initialClips));
  const [kitGeneration, setKitGeneration] = useState(() => savedMark(p.initialQuotes.length || p.initialCarousel.length ? { quotes: p.initialQuotes, carousel: p.initialCarousel } : null));
  // What is on screen at this moment, for the check after a generation comes back: the fields stay editable meanwhile.
  const onScreen = useRef({ clips: "", kit: "" });
  onScreen.current = { clips: fingerprint(clips), kit: fingerprint({ quotes, carousel }) };
  // Unsaved work is never replaced without asking: before the request, and again if it was edited while the request
  // ran. When the member keeps their edits the new draft is not lost: the next draft hands it over at no charge.
  const KEPT = "Your edits were kept. Draft again to get the new draft; it is not charged twice.";
  // The one question that is open. "before" stays (busy) while the request runs; "after" holds the draft that came back.
  const [ask, setAsk] = useState<{ tool: "clips" | "kit"; phase: "before" | "after" } | null>(null);
  // Only the newest request may apply a held draft: a second draft, a talk change or leaving the page makes it stale.
  const seq = useRef(0); const held = useRef<(() => void) | null>(null);
  useEffect(() => { seq.current += 1; held.current = null; setAsk(null); return () => { seq.current += 1; held.current = null; }; }, [p.talkId]);
  const what = (tool: "clips" | "kit") => (tool === "clips" ? "clip plan" : "quote kit");
  const genClips = (confirmed = false) => { if (!confirmed && clipsDirty && clips.length > 0) { setAsk({ tool: "clips", phase: "before" }); return; }
    const mine = ++seq.current; held.current = null; if (!confirmed) setAsk(null); const before = fingerprint(clips); run(async () => {
    setLint(null);
    const r = await postAi("clip_plan", p.talkId, { source: source === "script" ? "locked_script" : "transcript", transcript: source === "paste" ? pasted : "" }, clipsGeneration);
    if (mine !== seq.current) return;
    if (!r.ok) { setAsk(null); if (r.generation) setClipsGeneration(r.generation); return fail(r); }
    const apply = () => {
      if (r.generation) setClipsGeneration(r.generation);
      setLint({ linterRan: r.linterRan, flags: r.flags });
      const out = (r.output?.clips ?? []) as Clip[]; setClips(out); setOk(`${out.length} clips drafted. Check each one against the ${MAX_CLIP_SECONDS}-second cap, then save.`);
    };
    if (onScreen.current.clips !== before) { held.current = apply; setAsk({ tool: "clips", phase: "after" }); return; }
    setAsk(null); apply();
  }); };
  const [plan, setPlan] = useState<ClipPlanRef>(p.initialPlan);
  const saveClips = () => run(async () => {
    const r = await postAmplify("clip_plan", p.talkId, { clips, plan_id: plan.id, revision: plan.revision }); if (!r.ok) return fail(r);
    setPlan({ id: r.data?.id ?? null, revision: r.data?.revision ?? null }); setSavedClips(fingerprint(clips)); setOk("Clip plan saved.");
  });
  const genQuotes = (confirmed = false) => { if (!confirmed && kitDirty && (quotes.length > 0 || carousel.length > 0)) { setAsk({ tool: "kit", phase: "before" }); return; }
    const mine = ++seq.current; held.current = null; if (!confirmed) setAsk(null); const before = fingerprint({ quotes, carousel }); run(async () => {
    setLint(null);
    const r = await postAi("quote_carousel", p.talkId, { source: source === "script" ? "locked_script" : "transcript", transcript: source === "paste" ? pasted : "" }, kitGeneration);
    if (mine !== seq.current) return;
    if (!r.ok) { setAsk(null); return fail(r); }
    const apply = () => {
      if (r.generation) setKitGeneration(r.generation);
      setLint({ linterRan: r.linterRan, flags: r.flags });
      setQuotes((r.output?.quotes ?? []) as Quote[]); setCarousel((r.output?.carousel ?? []) as CarouselSlide[]); setSel(0); setOk("Quotes and carousel drafted. Edit, then save.");
    };
    if (onScreen.current.kit !== before) { held.current = apply; setAsk({ tool: "kit", phase: "after" }); return; }
    setAsk(null); apply();
  }); };
  const saveKit = () => run(async () => {
    const r = await kitQueue.save("quote_kit", p.talkId, { quotes, carousel }); if (!r.ok) return fail(r); setSavedKit(fingerprint({ quotes, carousel })); setOk("Quote kit saved.");
  });

  const upd = (i: number, patch: Partial<Clip>) => setClips((c) => c.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const cur = quotes[sel] ?? null;
  const [theme, setTheme] = useState<QuoteThemeKey>(DEFAULT_QUOTE_THEME);
  const svg = useMemo(() => buildQuoteCardSvg({ text: cur?.text ?? "", attribution: cur?.attribution ?? (p.speakerName || undefined) }, theme), [cur, p.speakerName, theme]);
  const downloadPng = async () => {
    setMsg(null);
    try {
      const blob = await svgToPngBlob(svg);
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a"); a.href = url; a.download = `quote-card-${sel + 1}-${theme}.png`;
      document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) { setMsg({ code: "PNG_FAILED", message: e instanceof Error ? e.message : "Could not create the PNG. Download the SVG instead." }); }
  };
  const carouselText = carousel.map((s) => `${s.slide}. ${s.heading}\n${s.body}`).join("\n\n");
  const valid = clipsValid(clips);
  const confirmFor = (a: { tool: "clips" | "kit"; phase: "before" | "after" }) => a.phase === "before"
    ? <InlineConfirm question={`Your ${what(a.tool)} has changes that are not saved. Draft again and replace them?`} yes="Yes, replace it" no="No, keep mine" busy={pending} onYes={() => (a.tool === "clips" ? genClips(true) : genQuotes(true))} onNo={() => setAsk(null)} />
    : <InlineConfirm question={`You changed your ${what(a.tool)} while the new draft was being written. Replace your changes with the new draft?`} yes="Yes, replace it" no="No, keep mine" onYes={() => { const apply = held.current; held.current = null; setAsk(null); apply?.(); }} onNo={() => { held.current = null; setAsk(null); setOk(KEPT); }} />;

  return (
    <div className="flex flex-col gap-4" aria-busy={pending || undefined}>
      <PageHead title="Clips & Quotes">Plan short clips and shareable quote cards from your talk. These are text cues only: you cut the video with your own tools. We never ask for your camera or microphone.</PageHead>
      <ComplianceNote />
      <MsgBanner msg={msg} what="Clip and quote tools" onClear={() => setMsg(null)} />
      <Notice text={ok} />
      {lint && <LinterNotice linterRan={lint.linterRan} flags={lint.flags} />}

      <Card className="flex flex-col gap-3">
        <h2 className="t-section">Source text</h2>
        <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Source">
          {(() => {
            const opts = [
              { value: "script" as const, disabled: !p.scriptText, label: p.scriptLocked ? "Locked script" : "Latest script" },
              { value: "paste" as const, disabled: false, label: "Paste a transcript" },
            ];
            return opts.map((opt) => (
              <button
                key={opt.value}
                type="button"
                role="radio"
                aria-checked={source === opt.value}
                disabled={opt.disabled}
                tabIndex={radioTabIndex(opts, source, opt.value)}
                onClick={() => setSource(opt.value)}
                onKeyDown={(e) => onRadioGroupKeyDown(e, opts, source, setSource)}
                className={cx("min-h-11 rounded-[var(--radius)] border px-3 t-compact disabled:opacity-60", source === opt.value ? "border-[var(--accent-solid)] bg-[var(--surface-2)] font-medium" : "border-[var(--input)]")}
              >{opt.label}</button>
            ));
          })()}
        </div>
        {source === "paste" ? <textarea value={pasted} onChange={(e) => setPasted(e.target.value)} rows={6} className={taClass} aria-label="Transcript" placeholder="Paste the transcript of your talk" />
          : <p className="t-compact text-[var(--text-secondary)]">{p.scriptText ? `Using your ${p.scriptLocked ? "locked" : "latest"} script (${p.scriptText.split(/\s+/).length.toLocaleString("en-US")} words).` : "No script yet. Paste a transcript instead."}</p>}
      </Card>

      {/* F4.5 */}
      <Card className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="t-section">Clip plan</h2>
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" loading={pending} disabled={!sourceText.trim()} onClick={() => genClips()}>{clips.length ? "Draft again" : "Draft clips with our system"}</Button>
            <Button variant="ghost" onClick={() => setClips((c) => [...c, emptyClip()])}>Add clip</Button>
          </div>
        </div>
        {ask?.tool === "clips" && confirmFor(ask)}
        <p className="t-metadata text-[var(--text-secondary)]">Post each clip natively, tag @TEDx, keep it to {MAX_CLIP_SECONDS} seconds or less, and use the official video only. No TED or TEDx logo.</p>
        {clips.length === 0 && <p className="t-compact text-[var(--text-secondary)]">No clips yet. Draft from your script or add one by hand.</p>}
        <ul className="flex flex-col gap-3">
          {clips.map((c, i) => {
            const probs = clipProblems(c); const bad = c.duration_seconds > MAX_CLIP_SECONDS;
            return (
              <li key={i} className="flex flex-col gap-2 rounded-[var(--radius)] border border-[var(--border-subtle)] p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className={cx("t-metadata rounded-full px-2 py-1", bad ? "bg-[var(--surface-2)] text-[var(--danger-text)]" : "bg-[var(--surface-2)] text-[var(--success-text)]")}>{bad ? `Over ${MAX_CLIP_SECONDS}s` : `${c.duration_seconds || 0}s, within cap`}</span>
                  <div className="flex gap-1"><CopyButton text={c.post_text} label="Copy post" /><Button size="sm" variant="ghost" className="min-h-11" onClick={() => setClips((x) => x.filter((_, j) => j !== i))}>Remove</Button></div>
                </div>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <label className="flex flex-col t-metadata sm:col-span-2">Title<input value={c.title} onChange={(e) => upd(i, { title: e.target.value })} className={inputClass} /></label>
                  <label className="flex flex-col t-metadata">Start cue<input value={c.start_cue} onChange={(e) => upd(i, { start_cue: e.target.value })} className={inputClass} placeholder="e.g. 02:10, “When I was nine…”" /></label>
                  <label className="flex flex-col t-metadata">End cue<input value={c.end_cue} onChange={(e) => upd(i, { end_cue: e.target.value })} className={inputClass} /></label>
                  <label className="flex flex-col t-metadata">Duration (seconds)<input type="number" min={1} inputMode="numeric" value={c.duration_seconds || ""} onChange={(e) => upd(i, { duration_seconds: Number(e.target.value) })} className={cx(inputClass, bad && "border-[var(--danger-text)]")} /></label>
                  <label className="flex flex-col t-metadata">Hook<input value={c.hook} onChange={(e) => upd(i, { hook: e.target.value })} className={inputClass} /></label>
                  <label className="flex flex-col t-metadata sm:col-span-2">Quotable line<input value={c.quotable_line} onChange={(e) => upd(i, { quotable_line: e.target.value })} className={inputClass} /></label>
                  <label className="flex flex-col t-metadata sm:col-span-2">Post text<textarea value={c.post_text} onChange={(e) => upd(i, { post_text: e.target.value })} rows={3} className={taClass} /></label>
                </div>
                {probs.length > 0 && <ErrorNote>{probs.join(" ")}</ErrorNote>}
                {c.post_text && !/@TEDx/i.test(c.post_text) && <p className="t-metadata text-[var(--warning-text)]">Reminder: tag @TEDx in the post.</p>}
              </li>
            );
          })}
        </ul>
        <div><Button loading={pending} disabled={!clipsDirty || !valid} onClick={saveClips}>Save clip plan</Button>{clipsDirty && valid && <span role="status" className="t-metadata ml-2 text-[var(--warning-text)]">Unsaved changes.</span>}</div>
        {!valid && <ErrorNote>Fix the clips marked above first.</ErrorNote>}
      </Card>

      {/* F4.6 */}
      <Card className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="t-section">Quote cards & carousel</h2>
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" loading={pending} disabled={!sourceText.trim()} onClick={() => genQuotes()}>{quotes.length ? "Draft again" : "Draft quotes with our system"}</Button>
            <Button variant="ghost" onClick={() => { setQuotes((q) => [...q, { text: "" }]); setSel(quotes.length); }}>Add quote</Button>
          </div>
        </div>
        {ask?.tool === "kit" && confirmFor(ask)}
        {quotes.length === 0 ? <p className="t-compact text-[var(--text-secondary)]">No quotes yet. Draft from your script or add one by hand.</p> : (
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <div className="flex min-w-0 flex-col gap-2">
              <div className="flex flex-wrap gap-1" role="tablist" aria-label="Quotes">
                {quotes.map((_, i) => <button key={i} role="tab" aria-selected={i === sel} onClick={() => setSel(i)} className={cx("h-11 min-w-11 rounded-[var(--radius)] border px-3 t-compact", i === sel ? "border-[var(--accent-solid)] bg-[var(--surface-2)] font-medium" : "border-[var(--input)]")}>{i + 1}</button>)}
              </div>
              {cur && <>
                <label className="flex flex-col t-metadata">Quote<textarea value={cur.text} rows={4} onChange={(e) => setQuotes((q) => q.map((x, j) => (j === sel ? { ...x, text: e.target.value } : x)))} className={taClass} /></label>
                <label className="flex flex-col t-metadata">Attribution<input value={cur.attribution ?? ""} placeholder={p.speakerName} onChange={(e) => setQuotes((q) => q.map((x, j) => (j === sel ? { ...x, attribution: e.target.value } : x)))} className={inputClass} /></label>
                <div className="flex flex-col gap-1" role="radiogroup" aria-label="Card theme">
                  <span className="t-metadata">Theme</span>
                  <div className="flex flex-wrap gap-2">
                    {(() => {
                      const opts = QUOTE_THEMES.map((item) => ({ value: item.key }));
                      return QUOTE_THEMES.map((t) => (
                        <button
                          key={t.key}
                          type="button"
                          role="radio"
                          aria-checked={theme === t.key}
                          tabIndex={radioTabIndex(opts, theme, t.key)}
                          onClick={() => setTheme(t.key)}
                          onKeyDown={(e) => onRadioGroupKeyDown(e, opts, theme, setTheme)}
                          className={cx("inline-flex min-h-11 items-center gap-2 rounded-[var(--radius)] border px-3 t-compact", theme === t.key ? "border-[var(--accent-solid)] bg-[var(--surface-2)] font-medium" : "border-[var(--input)]")}
                        >
                          <span aria-hidden className="inline-block size-4 rounded-full border border-[var(--border)]" style={{ background: `linear-gradient(135deg, ${t.bg} 50%, ${t.accent} 50%)` }} />{t.label}
                        </button>
                      ));
                    })()}
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  <a download={`quote-card-${sel + 1}-${theme}.svg`} href={svgDataUrl(svg)} className="inline-flex min-h-11 items-center rounded-[var(--radius)] border border-[var(--border)] px-3 t-compact hover:bg-[var(--surface-2)]">Download SVG</a>
                  <Button variant="secondary" className="min-h-11" onClick={downloadPng}>Download PNG</Button>
                  <a href={`/api/export/quote-card/${p.talkId}?index=${sel}`} className="inline-flex min-h-11 items-center rounded-[var(--radius)] border border-[var(--border)] px-3 t-compact hover:bg-[var(--surface-2)]">Download saved card</a>
                  <CopyButton text={cur.text} label="Copy quote" />
                  <Button size="sm" variant="ghost" className="min-h-11" onClick={() => { setQuotes((q) => q.filter((_, j) => j !== sel)); setSel(0); }}>Remove</Button>
                </div>
              </>}
            </div>
            <div className="min-w-0"><div className="overflow-hidden rounded-[var(--radius)] border border-[var(--border-subtle)]" dangerouslySetInnerHTML={{ __html: svg.replace(/ width="1200" height="630"/, ' style="display:block;width:100%;height:auto"') }} /><p className="t-metadata mt-1 text-[var(--text-muted)]">Live preview, 1200×630. “Download saved card” uses the last saved version.</p></div>
          </div>
        )}

        <h3 className="t-label mt-2 text-[var(--text-muted)]">LinkedIn carousel (7 slides)</h3>
        <div>{carousel.length === 0
          ? <Button variant="ghost" onClick={() => setCarousel(Array.from({ length: 7 }, (_, i) => ({ slide: i + 1, heading: "", body: "" })))}>Start a blank 7-slide carousel</Button>
          : <Button variant="ghost" disabled={pending} onClick={() => setCarousel([])}>Clear carousel</Button>}</div>
        <ol className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {carousel.map((s, i) => (
            <li key={i} className="flex flex-col gap-1 rounded-[var(--radius)] border border-[var(--border-subtle)] p-3">
              <span className="t-metadata text-[var(--text-muted)]">Slide {s.slide}</span>
              <input aria-label={`Slide ${s.slide} heading`} value={s.heading} onChange={(e) => setCarousel((c) => c.map((x, j) => (j === i ? { ...x, heading: e.target.value } : x)))} className={inputClass} />
              <textarea aria-label={`Slide ${s.slide} body`} value={s.body} rows={3} onChange={(e) => setCarousel((c) => c.map((x, j) => (j === i ? { ...x, body: e.target.value } : x)))} className={taClass} />
            </li>
          ))}
        </ol>
        <div className="flex flex-wrap gap-2">
          <Button loading={pending} disabled={!kitDirty} onClick={saveKit}>Save quote kit</Button>{kitDirty && <span role="status" className="t-metadata ml-2 text-[var(--warning-text)]">Unsaved changes.</span>}
          {carousel.length > 0 && <CopyButton text={carouselText} label="Copy carousel text" />}
        </div>
      </Card>
    </div>
  );
}
