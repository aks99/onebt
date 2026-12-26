"use client";
import { useBlurSave } from "@/components/ui/useBlurSave";
import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { SaveStatus, type SaveState } from "@/components/ui/SaveStatus";
import { ErrorNote } from "@/components/ui/ErrorNote";
import { InlineConfirm } from "@/components/ui/InlineConfirm";
import { AiActionNote } from "@/components/ui/AiActionNote";
import { StepFooter } from "@/components/ui/StepFooter";
import { WhatToDo } from "@/components/ui/WhatToDo";
import { useUiMode } from "@/components/ui/GuidedHint";
import { AUTOSAVE_NOTE, GENERIC_ERROR, aiNote } from "@/lib/ui/copy";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { AIDraftBlock, Button, Card } from "@onebigtalk/ui";
import { generatePack, resetPackField, savePitchKit, saveWritingSample, updatePackField, type PackFields } from "@/app/(app)/find/pitch/actions";
import { Gate, gateFor } from "@/components/Gate";
import { CopyButton } from "@/components/amplify/shared";
import { useServerFields } from "@/components/ui/useServerState";
import { useAutosave } from "@/components/ui/useAutosave";
import { LIMITS } from "@/lib/pipeline/limits";
import { LimitCounter } from "@/components/pipeline/LimitCounter";
import { FieldTools } from "@/components/workspace/FieldTools";
import { BioBuilderCard, type BuilderCardSaved } from "@/components/promise/BuilderCards";
import type { FieldSource } from "@/lib/workspace/types";
import type { PlanState } from "@/lib/access";
import { PlanPauseNotice, PlanUnknownNotice } from "@/components/ui/PlanPauseNotice";

export interface PackRow { id: string; version: number; fields: PackFields; ai_fields: PackFields; field_sources: Record<string, string>; stale: boolean; pitch_kit: { length_seconds?: number; checklist?: Record<string, boolean>; self_review?: Record<string, string>; link?: string | null } | null; created_at: string }

const BLOCKS: { key: keyof PackFields; title: string; hint: string; rows?: number }[] = [
  { key: "titles", title: "Titles (up to 5)", hint: "Specific, verb-driven, searchable, 60 characters at most, no generic praise. One per line.", rows: 3 },
  { key: "one_sentence", title: "One-sentence idea", hint: "15 words or fewer, a claim someone could disagree with.", rows: 2 },
  { key: "idea_statement", title: "Idea statement", hint: "180 to 230 words: surprising claim, belief it challenges, evidence, why now, who it helps.", rows: 8 },
  { key: "why_now", title: "Why now", hint: "90 to 130 words.", rows: 4 },
  { key: "why_you", title: "Why you", hint: "Original work and lived experience. Never coach, speaker or author of.", rows: 4 },
  { key: "accomplishment", title: "Accomplishment", hint: "One concrete thing, 100 words at most. Uses your Prior Stages when they fit.", rows: 3 },
  { key: "bio_150", title: "Bio (150 words)", hint: "Answers why trust this person.", rows: 5 },
  { key: "bio_250", title: "Bio (250 words)", hint: "", rows: 7 },
  { key: "youtube_bio", title: "Bio for the video description", hint: "4 to 7 sentences.", rows: 4 },
  { key: "links", title: "Links", hint: "Your words: website, LinkedIn, articles, a public talk link if you have one.", rows: 2 },
];
// The eight prose boxes have polish and previous versions. Their limits are the registry's (lib/workspace/fields.ts imports
// server code, so a client file keeps its own small copy of the word limits).
const PROSE = new Set<string>(["one_sentence", "idea_statement", "why_now", "why_you", "accomplishment", "bio_150", "bio_250", "youtube_bio"]);
const MAX_WORDS: Record<string, number> = { one_sentence: 15, bio_150: 150, bio_250: 250 };
/** For a paying member with the workspace switch on: the talk, the saved bio sentence and whether the Speaker Promise is complete. */
export interface PitchWorkspace { talkId: string; bio: BuilderCardSaved | null; promiseReady: boolean }
const CHECKLIST = ["Standing, not sitting", "Well lit, light on your face", "Eye-line at the lens", "Dressed as you would be on stage", "Quiet room, no echo", "Phone or camera at eye height", "The first sentence is the idea", "Finished under the time"];
const SELF_REVIEW = [{ key: "first_sentence", q: "Did I state the idea in the first sentence?" }, { key: "under_time", q: "Did I finish under time? By how much?" }, { key: "three_beats", q: "Idea, why it matters, why me: were all three there?" }, { key: "redo", q: "One thing I would redo" }];

// S3.8 Pitch Pack and the text-only Pitch Video Kit (F1.4.1, F1.4.2). The member films on their own device.
export function PitchStudio({ pack, hasLockedIdea, hasSample, packsLeft, workspace, plan }: { plan?: PlanState | null; pack: PackRow | null; hasLockedIdea: boolean; hasSample: boolean; packsLeft: number | null; workspace?: PitchWorkspace }) {
  // Follows the server field by field, so a generated or regenerated pack shows at once and typing elsewhere is kept.
  const serverFields = useMemo(() => flatten(pack?.fields ?? {}), [pack?.fields]);
  const [drafts, setDrafts, noteSent] = useServerFields(serverFields);
  const [msg, setMsg] = useState<{ code: string; message: string; what: string } | null>(null);
  const [steer, setSteer] = useState("");
  const [confirmRedo, setConfirmRedo] = useState(false);
  const guided = useUiMode() === "guided";
  // Per box: "✓ Saved" only after the server said ok, and back to idle as soon as that box is edited again.
  const [fieldState, setFieldState] = useState<Record<string, SaveState>>({});
  const editSeq = useRef<Record<string, number>>({});
  const [sample, setSample] = useState("");
  const [pending, start] = useTransition();
  const router = useRouter();
  const blurSave = useBlurSave();
  // "Edit" saves fire when a field loses focus, often because a button is being pressed: they must not make the buttons busy.
  const [notice, setNotice] = useState<string | null>(null);
  const run = (what: string, fn: () => Promise<{ ok: boolean; code?: string; message?: string; data?: { notice?: string | null } }>) => { setMsg(null); const work = async () => { const r = await fn(); if (!r.ok) setMsg({ code: r.code ?? "ERROR", message: r.message ?? GENERIC_ERROR, what }); else { if (what === "Pitch Pack") setNotice(r.data?.notice ?? null); router.refresh(); } }; if (what === "Edit") blurSave.save(work); else start(work); };
  // The free plan includes one Pitch Pack: with none left the existing pack stays, and the button does not run.
  // A null plan means the plan could not be read, which is not "unlimited": the button waits for a reload.
  const planUnknown = plan === null;
  const noPacksLeft = packsLeft === 0 || !!plan?.paused || planUnknown;
  // The first draft comes back when the box holds the member's words, or any text other than that draft (a polish or a restored version).
  const firstDrafts = useMemo(() => flatten(pack?.ai_fields ?? {}), [pack?.ai_fields]);
  const canReset = (k: string) => (pack?.ai_fields as Record<string, unknown> | undefined)?.[k] !== undefined && (pack?.field_sources?.[k] === "user" || (serverFields[k] ?? "") !== (firstDrafts[k] ?? ""));
  // Saves of one box go one after the other, so a polish applied while a blur save is in flight is the text that ends up saved.
  const chain = useRef<Record<string, Promise<unknown>>>({});
  const queued = <T,>(k: string, fn: () => Promise<T>): Promise<T> => { const p = (chain.current[k] ?? Promise.resolve()).catch(() => undefined).then(fn); chain.current[k] = p; return p; };
  // Text put in a box by a polish or a put-back: leaving the box again must not save it as the member's own. If its save
  // failed, leaving the box tries again with the same source.
  const applied = useRef<Record<string, { text: string; source: FieldSource; saved: boolean }>>({});
  async function applyText(k: keyof PackFields, next: string, source: FieldSource) {
    if (!pack) return;
    editSeq.current[k] = (editSeq.current[k] ?? 0) + 1;
    const seq = editSeq.current[k];
    const mine = { text: next, source, saved: true };
    applied.current[k] = mine;
    setDrafts((d) => ({ ...d, [k]: next })); noteSent(k, next);
    setFieldState((m) => ({ ...m, [k]: "saving" })); setMsg(null);
    let ok = false;
    try {
      const r = await queued(k, () => updatePackField(pack.id, k, next, source));
      ok = r.ok;
      if (!r.ok) setMsg({ code: r.code ?? "ERROR", message: r.message ?? GENERIC_ERROR, what: "Edit" }); else router.refresh();
    } catch { setMsg({ code: "ERROR", message: GENERIC_ERROR, what: "Edit" }); }
    finally { mine.saved = ok; if ((editSeq.current[k] ?? 0) === seq) setFieldState((m) => ({ ...m, [k]: ok ? "saved" : "error" })); }
  }
  const label = (k: string) => pack?.field_sources?.[k] === "user" ? "your_words" : "ai_draft";

  return (
    <div className="flex flex-col gap-4" aria-busy={pending || undefined}>
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div className="flex flex-col gap-2"><h1 className="t-page-title">Pitch Pack</h1><p className="t-compact text-[var(--text-secondary)]">The reusable material every form asks for, written from your locked idea and your own words. Personalize it per event from each application.</p><p className="t-compact text-[var(--text-secondary)]">{AUTOSAVE_NOTE}</p></div>
        <div className="flex w-full flex-col gap-1 sm:w-auto sm:items-start">
          <div className="flex flex-wrap items-end gap-2">
            <label className="flex w-full min-w-0 flex-col gap-1 t-compact sm:w-72">Anything you want it to focus on? (optional)<input value={steer} onChange={(e) => setSteer(e.target.value)} placeholder="For example: plainer, warmer, for a health audience" className="h-11 w-full min-w-0 rounded-[var(--radius)] border border-[var(--input)] bg-[var(--surface)] px-3 t-body" /></label>
            <Button variant={pack ? "secondary" : "milestone"} disabled={!hasLockedIdea || noPacksLeft} loading={pending && !confirmRedo} loadingLabel="Writing your pack" onClick={() => (pack ? setConfirmRedo(true) : run("Pitch Pack", () => generatePack(steer)))}>{pack ? "Draft again" : "Draft my Pitch Pack with our system"}</Button>
          </div>
          {confirmRedo && <InlineConfirm question="This writes a new version of your Pitch Pack. Parts you changed may be rewritten. Draft it again?" yes="Yes, replace it" no="No, keep mine" busy={pending} onYes={() => { setConfirmRedo(false); run("Pitch Pack", () => generatePack(steer)); }} onNo={() => setConfirmRedo(false)} />}
          {pending && <p role="status" className="t-compact">Writing your Pitch Pack. You can stay on this page and wait.</p>}
          <AiActionNote>{aiNote({})}</AiActionNote>
          {planUnknown ? <PlanUnknownNotice /> : plan?.paused ? <PlanPauseNotice until={plan.pausedUntil} /> : packsLeft === 0 &&
            <span className="t-metadata text-[var(--text-muted)]">Free plan: one draft. Members draft again as often as they like.</span>}
        </div>
      </div>
      <WhatToDo steps={["Press Draft my Pitch Pack with our system. It takes about a minute.", "Read each part and change anything that does not sound like you. Your changes are saved when you leave a box.", "Press Copy to paste a part into an organizer's form."]} />
      {!hasLockedIdea && <Card><p className="t-body text-[var(--text-secondary)]">Lock an idea in the Idea Lab first. The pack is written only from the locked idea, your interview and your Prior Stages.</p></Card>}
      {pack?.stale && <div role="status" className="rounded-[var(--radius)] border border-[var(--warning-text)] bg-[var(--surface-2)] p-3 t-compact">Your idea or Prior Stages changed after this pack was written. Draft it again, or edit the accomplishment and why-you blocks.</div>}
      {notice && <p role="status" className="rounded-[var(--radius)] border border-[var(--warning-text)] bg-[var(--surface-2)] p-3 t-compact">{notice}</p>}
      {msg && (gateFor(msg.code, msg.message, msg.what) ? <Gate {...gateFor(msg.code, msg.message, msg.what)!} onNotNow={() => setMsg(null)} /> : <ErrorNote>{msg.message}</ErrorNote>)}

      {!hasSample && (
        <Card className="flex flex-col gap-2">
          <h2 className="t-section">Sound like you (optional, 2 min)</h2>
          <p className="t-compact text-[var(--text-secondary)]">Paste 200 characters or more of something you wrote: an email, a post, a page from your book. The pack borrows your rhythm, never your facts.</p>
          <textarea rows={4} value={sample} onChange={(e) => setSample(e.target.value)} aria-label="A sample of your own writing" className="w-full rounded-[var(--radius)] border border-[var(--input)] bg-[var(--surface)] p-3 t-body" />
          <div className="flex flex-wrap items-center gap-3"><Button size="sm" variant="secondary" disabled={sample.trim().length < 200} loading={pending} onClick={() => run("Writing sample", () => saveWritingSample(sample))}>Save sample</Button><span className="t-metadata tabular text-[var(--text-muted)]">{sample.trim().length} / 200 characters</span></div>
        </Card>
      )}

      {workspace && (
        <>
          <p className="t-compact"><Link href="/find/promise" className="inline-flex min-h-11 items-center underline underline-offset-2">{workspace.promiseReady && (pack || hasLockedIdea) ? "This pack reads your Speaker Promise" : "Add your Speaker Promise to sharpen the next draft"}</Link></p>
          <BioBuilderCard talkId={workspace.talkId} packId={pack?.id ?? null} currentBio={serverFields.bio_150 ?? ""} saved={workspace.bio} onUsed={(s) => { noteSent("bio_150", s); router.refresh(); }} />
        </>
      )}

      {pack && (
        <>
          {BLOCKS.map((b) => {
            const v = drafts[b.key] ?? "";
            return (
              <AIDraftBlock key={b.key} label={b.key === "links" ? "your_words" : label(b.key)} title={b.title} whyThis={b.hint || undefined} defaultWhyOpen={guided}>
                <textarea rows={b.rows ?? 4} value={v} onChange={(e) => { editSeq.current[b.key] = (editSeq.current[b.key] ?? 0) + 1; delete applied.current[b.key]; setFieldState((m) => ({ ...m, [b.key]: "idle" })); setDrafts({ ...drafts, [b.key]: e.target.value }); }} onBlur={() => { const put = applied.current[b.key]; if (put?.text === v) { if (!put.saved) void applyText(b.key, v, put.source); return; } if (v !== (flatten(pack.fields)[b.key] ?? "")) { noteSent(b.key, v); const seq = editSeq.current[b.key] ?? 0; setFieldState((m) => ({ ...m, [b.key]: "saving" })); run("Edit", () => queued(b.key, async () => { let ok = false; try { const r = await updatePackField(pack.id, b.key, v); ok = r.ok; return r; } finally { if ((editSeq.current[b.key] ?? 0) === seq) setFieldState((m) => ({ ...m, [b.key]: ok ? "saved" : "error" })); } })); } }} className="w-full rounded-[var(--radius)] border border-[var(--input)] bg-[var(--surface)] p-3 t-body" aria-label={b.title} />
                <div className="mt-1 flex flex-wrap items-center gap-2 t-metadata text-[var(--text-muted)]">
                  <span className="tabular">{words(v)} words</span>
                  <LimitCounter length={v.length} limit={LIMITS.packField} />
                  <CopyButton compact text={v} />
                  {canReset(b.key) && <Button size="sm" variant="ghost" title="Put back the first draft from OneBigTalk" onClick={() => run("Reset", () => resetPackField(pack.id, b.key))}>From OneBigTalk<span className="sr-only">: put back the first draft of {b.title}</span></Button>}
                  {/* After the buttons: the note appears as the member leaves the box, and must not move Copy mid-click. */}
                  <SaveStatus state={fieldState[b.key] ?? "idle"} />
                </div>
                {workspace && PROSE.has(b.key) && <div className="mt-2"><FieldTools talkId={workspace.talkId} fieldKey={`pitch.${b.key}`} label={b.title} value={v} maxWords={MAX_WORDS[b.key]} onApply={(next, source) => applyText(b.key, next, source)} /></div>}
              </AIDraftBlock>
            );
          })}
          {(pack.fields.needs_source ?? []).length > 0 && <Card><h2 className="t-section">Claims that need a source</h2><ul className="list-disc pl-5 t-compact">{pack.fields.needs_source!.map((c, i) => <li key={i}>{c}</li>)}</ul></Card>}
          <PitchKit key={pack.id} pack={pack} />
        </>
      )}
      <StepFooter back={{ href: "/find/targets", label: "Saved events" }} next={{ href: "/find/applications", label: "use it in an application" }} />
    </div>
  );
}

function flatten(f: PackFields): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(f)) { if (k === "needs_source") continue; out[k] = Array.isArray(v) ? v.join("\n") : (v as string) ?? ""; }
  return out;
}
function words(s: string) { return s.trim() ? s.trim().split(/\s+/).length : 0; }

// F1.4.2: script with three beats and timings, a shot checklist, a read-along pacer and a typed self-review.
// Nothing here records, uploads or stores a file. The member films on their own phone or laptop.
type Kit = { lengthSeconds: 60 | 90 | 120 | 180; checklist: Record<string, boolean>; selfReview: Record<string, string>; linkPasted?: string };
const LINK_OK = /^https?:\/\/\S+$/i;
// P2-L8: the kit saves itself after a pause, like every other box on this page, says "Saved" through the shared status
// and asks before the page is left with something unsaved. "Save kit" stays as a way to save at once.
function PitchKit({ pack }: { pack: PackRow }) {
  const [len, setLen] = useState<60 | 90 | 120 | 180>((pack.pitch_kit?.length_seconds as any) ?? 90);
  const [checks, setChecks] = useState<Record<string, boolean>>(pack.pitch_kit?.checklist ?? {});
  const [review, setReview] = useState<Record<string, string>>(pack.pitch_kit?.self_review ?? {});
  const [link, setLink] = useState(pack.pitch_kit?.link ?? "");
  const [status, setStatus] = useState<SaveState>("idle");
  const [error, setError] = useState<string | null>(null);
  const payload = (k: Kit) => JSON.stringify({ lengthSeconds: k.lengthSeconds, checklist: k.checklist, selfReview: k.selfReview, linkPasted: k.linkPasted || "" });
  const confirmed = useRef(payload({ lengthSeconds: len, checklist: checks, selfReview: review, linkPasted: link }));
  const autosave = useAutosave(async (_key, value) => {
    const kit = JSON.parse(value) as Kit;
    setStatus("saving"); setError(null);
    // A2-M10: the box is sent as typed. An empty box clears the link; half a link keeps the stored one (the server says so).
    const r = await savePitchKit(pack.id, { ...kit, linkPasted: (kit.linkPasted ?? "").trim() });
    if (r.ok) { confirmed.current = value; setStatus("saved"); } else { setStatus("error"); setError(r.message ?? GENERIC_ERROR); }
    return { ok: r.ok };
  });
  const commit = (next: Partial<Kit>) => {
    const kit: Kit = { lengthSeconds: len, checklist: checks, selfReview: review, linkPasted: link, ...next };
    setStatus((cur) => (cur === "saved" ? "idle" : cur));
    autosave.change("kit", payload(kit), confirmed.current);
  };
  const linkBad = link.trim() !== "" && !LINK_OK.test(link.trim());
  const script = pack.fields.pitch_video_script_90s ?? "";
  const scaled = Math.round(len / 90 * 100);
  return (
    <Card className="flex flex-col gap-3">
      <h2 className="t-section">Pitch video kit (text)</h2>
      <p className="t-compact text-[var(--text-secondary)]">Some forms ask for a short video. You film it on your own phone or laptop. Here is the script, the checklist and a self-review to fill in afterwards. Nothing is uploaded here.</p>
      <div className="flex flex-wrap items-center gap-2 t-compact">Length the form asks for:
        {[60, 90, 120, 180].map((n) => <button key={n} type="button" aria-pressed={len === n} onClick={() => { setLen(n as any); commit({ lengthSeconds: n as any }); }} className={`h-10 rounded-full border px-3 ${len === n ? "border-[var(--accent-outline)] bg-[var(--surface-2)]" : "border-[var(--border-subtle)]"}`}>{n} s</button>)}
        {len !== 90 && <span className="text-[var(--text-muted)]">The script below is written for 90 seconds; aim for about {scaled}% of its length.</span>}
      </div>
      <AIDraftBlock label="ai_draft" title="Script: idea (0 to 30 s), why it matters (30 to 60 s), why you (60 to 90 s)">
        <p className="t-body whitespace-pre-wrap">{script || "Draft the pack to get the script."}</p>
      </AIDraftBlock>
      {script && <Pacer text={script} seconds={len} />}
      <div className="grid gap-2 sm:grid-cols-2">
        <div><h3 className="t-label mb-1 text-[var(--text-muted)]">SHOT CHECKLIST</h3><ul className="flex flex-col gap-1 t-compact">{CHECKLIST.map((c) => <li key={c}><label className="flex items-center gap-2"><input type="checkbox" className="h-6 w-6" checked={!!checks[c]} onChange={(e) => { const next = { ...checks, [c]: e.target.checked }; setChecks(next); commit({ checklist: next }); }} />{c}</label></li>)}</ul></div>
        <div><h3 className="t-label mb-1 text-[var(--text-muted)]">SELF-REVIEW AFTER FILMING</h3><div className="flex flex-col gap-2">{SELF_REVIEW.map((q) => <label key={q.key} className="t-compact">{q.q}<input value={review[q.key] ?? ""} onChange={(e) => { const next = { ...review, [q.key]: e.target.value }; setReview(next); commit({ selfReview: next }); }} onBlur={() => { void autosave.flush("kit"); }} className="mt-1 h-10 w-full rounded-[var(--radius)] border border-[var(--input)] bg-[var(--surface)] px-2" /><LimitCounter length={(review[q.key] ?? "").length} limit={LIMITS.selfReview} /></label>)}</div></div>
      </div>
      <label className="t-compact">Unlisted link, if a form asks for the video (a link, never a file)<input value={link} onChange={(e) => { setLink(e.target.value); commit({ linkPasted: e.target.value.trim() }); }} onBlur={() => { void autosave.flush("kit"); }} inputMode="url" placeholder="https://" className="mt-1 h-11 w-full rounded-[var(--radius)] border border-[var(--input)] bg-[var(--surface)] px-3" /></label>
      {linkBad && <p role="status" className="t-metadata text-[var(--text-muted)]">Not saved yet: paste the whole link, starting with http:// or https://. Your earlier link is kept until then. Paste a link, never a file.</p>}
      {error && <ErrorNote>{error}</ErrorNote>}
      <div className="flex flex-wrap items-center gap-3"><Button size="sm" variant="secondary" onClick={() => { if (!autosave.dirty) setStatus("saved"); void autosave.flush("kit"); }}>Save kit</Button><SaveStatus state={status} /></div>
    </Card>
  );
}

// Read-along pacer: highlights where you should be in the script as the seconds pass. A timer and text; no capture.
function Pacer({ text, seconds }: { text: string; seconds: number }) {
  const [running, setRunning] = useState(false);
  const [t, setT] = useState(0);
  const ref = useRef<ReturnType<typeof setInterval> | null>(null);
  useEffect(() => { if (running) ref.current = setInterval(() => setT((x) => Math.min(seconds, x + 1)), 1000); return () => { if (ref.current) clearInterval(ref.current); }; }, [running, seconds]);
  useEffect(() => { setT((x) => Math.min(seconds, x)); }, [seconds]);
  useEffect(() => { if (t >= seconds) setRunning(false); }, [t, seconds]);
  const wordsArr = text.split(/\s+/).filter(Boolean);
  const pos = Math.floor((t / seconds) * wordsArr.length);
  return (
    <div className="flex flex-col gap-2 rounded-[var(--radius)] bg-[var(--surface-2)] p-3">
      <div className="flex flex-wrap items-center gap-2 t-compact"><span className="t-timer tabular">{String(Math.floor(t / 60)).padStart(1, "0")}:{String(t % 60).padStart(2, "0")}</span><span className="text-[var(--text-muted)]">of {seconds} s</span>
        <Button size="sm" variant={running ? "ghost" : "secondary"} onClick={() => setRunning((r) => !r)}>{running ? "Pause" : t > 0 && t < seconds ? "Resume" : "Start pacer"}</Button><Button size="sm" variant="ghost" onClick={() => { setRunning(false); setT(0); }}>Reset</Button></div>
      <p className="t-body leading-relaxed" aria-live="off">{wordsArr.map((w, i) => <span key={i} className={i < pos ? "text-[var(--text-muted)]" : i === pos ? "bg-[var(--accent-solid)] text-[var(--accent-foreground)]" : ""}>{w} </span>)}</p>
    </div>
  );
}
