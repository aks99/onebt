"use client";
import { useId, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { AIDraftBlock, Button, Card, LinterFlag } from "@onebigtalk/ui";
import { expandIdea, lockIdea, refineThroughline, rescoreIdea, updateIdeaField } from "@/app/(app)/find/idea-lab/actions";
import { IDEA_FIELD_MAX_CHARS, RUBRIC, lockCheck, rubricScores, totalScore, type StoredIdeaScore } from "@/lib/find/ideaRules";
import { RubricRow, UnlockButton } from "./IdeaGrid";
import { Gate, gateFor } from "@/components/Gate";
import { ErrorNote } from "@/components/ui/ErrorNote";
import { AiActionNote } from "@/components/ui/AiActionNote";
import { WhatToDo } from "@/components/ui/WhatToDo";
import { StepFooter } from "@/components/ui/StepFooter";
import { useUiMode } from "@/components/ui/GuidedHint";
import { GENERIC_ERROR } from "@/lib/ui/copy";
import { HookBuilderCard, type BuilderCardSaved } from "@/components/promise/BuilderCards";
import { FieldTools } from "@/components/workspace/FieldTools";
import { ideaFieldKey } from "@/lib/workspace/fieldKeys";
import { TEMPLATES, wordCount } from "@/lib/workspace/sentences";

export interface IdeaDetail {
  id: string; talk_id: string; status: "candidate" | "locked" | "archived"; source: string;
  title_working: string | null; throughline: string | null; belief_challenged: string | null; antagonist: string | null;
  evidence_notes: string | null; audience_action: string | null; why_this_speaker: string | null; talk_type: string | null; risk_notes: string | null;
  // Not every stored score is a full scorecard: an unscored idea that was edited holds only `field_sources`.
  score: StoredIdeaScore | null;
}
const CLEARED = "You changed words the score was based on, so the score was cleared. Press Score again to score the new wording.";
export interface Expansion { thesis: string | null; why_it_matters: string | null; key_points: string[]; story_candidates: { moment: string; sensory_detail: string; change: string }[]; evidence_to_find: string[]; contrast: { what_is: string; what_could_be: string } | null; created_at: string }

type Field = "title_working" | "throughline" | "belief_challenged" | "antagonist" | "evidence_notes" | "audience_action" | "why_this_speaker";
const FIELDS: { key: Field; title: string; hint: string }[] = [
  { key: "throughline", title: "Your idea in one sentence", hint: "One sentence, 15 words at most, a claim someone could disagree with." },
  { key: "belief_challenged", title: "Belief it challenges", hint: "The widely held belief and how the idea challenges it." },
  { key: "antagonist", title: "Who disagrees", hint: "Who would argue against it, and why." },
  { key: "evidence_notes", title: "Evidence you have", hint: "What supports it; mark what still needs a source." },
  { key: "audience_action", title: "What the audience would do", hint: "One small winnable first step." },
  { key: "why_this_speaker", title: "Why you", hint: "Original work or lived experience, not credentials." },
];

// S3.3 Idea Card: every field editable in the member's words, scorecard with the quoted standard, expansion,
// throughline builder, lock with the soft-gate override reason. Phone-first: one column, panel below on small screens.
// `builder` is given only to a paying member with the workspace on: the saved hook sentence. Polish and previous versions
// are kept per idea, so they work on every candidate; an archived idea is only for reading.
export interface IdeaBuilder { hook: BuilderCardSaved | null }
export function IdeaCardDetail({ idea, expansion, canLock, scorecardsLeft, builder }: { idea: IdeaDetail; expansion: Expansion | null; canLock: boolean; scorecardsLeft: number | null; builder?: IdeaBuilder | null }) {
  const blanksId = useId();
  const [blanksOpen, setBlanksOpen] = useState(false);
  const [editing, setEditing] = useState<Field | null>(null);
  const [draft, setDraft] = useState("");
  const [msg, setMsg] = useState<{ code: string; message: string; what: string } | null>(null);
  const [override, setOverride] = useState("");
  const [showOverride, setShowOverride] = useState(false);
  const [tl, setTl] = useState<{ recommended: string; alternatives: string[]; generation: string; notice?: string | null } | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();
  const verdict = lockCheck(idea.score, override);
  const total = totalScore(idea.score);
  const guided = useUiMode() === "guided";

  // Set when a draft came back without its content guidelines check, so it is not read as checked.
  const [notice, setNotice] = useState<string | null>(null);

  const fieldLabel = (key: Field) => {
    const fs = idea.score?.field_sources;
    if (fs && key in fs) return fs[key] === "user" ? "your_words" : "ai_draft";
    return idea.source === "user" ? "your_words" : "ai_draft";
  };

  // Resolves to whether it went through, so FieldTools can keep a suggestion on screen when its save failed.
  function run(what: string, fn: () => Promise<{ ok: boolean; code?: string; message?: string; data?: unknown }>): Promise<boolean> {
    setMsg(null);
    return new Promise((resolve) => start(async () => {
      let r: Awaited<ReturnType<typeof fn>>;
      try { r = await fn(); } catch { r = { ok: false }; }   // the request never got an answer
      if (!r.ok) setMsg({ code: r.code ?? "ERROR", message: r.message ?? GENERIC_ERROR, what });
      else {
        const d = r.data as { notice?: string | null; unscored?: boolean } | undefined;
        setNotice(d?.unscored ? CLEARED : d?.notice ?? null);
        router.refresh();
      }
      resolve(r.ok);
    }));
  }

  return (
    <>
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px]" aria-busy={pending || undefined}>
      <div className="flex flex-col gap-4">
        <header className="flex flex-col gap-1">
          {idea.status === "locked" && <span className="t-label text-[var(--accent-text)]">LOCKED</span>}
          <h1 className="t-page-title">{idea.title_working}</h1>
          <p className="t-metadata text-[var(--text-muted)]">{idea.talk_type ? `${idea.talk_type} talk` : ""}{idea.risk_notes && idea.risk_notes !== "none" ? ` · note: ${idea.risk_notes}` : ""}</p>
        </header>

        <WhatToDo steps={["Read each part of the idea. Press Edit to put it in your own words.", "Look at the Scorecard to see what is strong and what to fix.", "When it sounds like you, press Lock this idea. You can unlock it later."]} />

        {notice && <p role="status" className="rounded-[var(--radius)] border border-[var(--warning-text)] bg-[var(--surface-2)] p-3 t-compact">{notice}</p>}
        {msg && (gateFor(msg.code, msg.message, msg.what) ? <Gate {...gateFor(msg.code, msg.message, msg.what)!} onNotNow={() => setMsg(null)} /> : <ErrorNote>{msg.message}</ErrorNote>)}

        {FIELDS.map((f) => {
          const v = idea[f.key] ?? "";
          const isEditing = editing === f.key;
          return (
            <AIDraftBlock key={f.key} label={fieldLabel(f.key)} title={f.title}
              steers={f.key === "throughline" ? ["shorter", "more personal", "sharper claim"] : undefined}
              onRegenerate={f.key === "throughline" ? (steer) => run("Idea sentence drafts", async () => { const r = await refineThroughline(idea.id, steer ?? "", tl?.generation); if (r.ok && r.data) setTl(r.data); return r; }) : undefined}
              whyThis={f.hint} defaultWhyOpen={guided}>
              {isEditing ? (
                <form className="flex flex-col gap-2" onSubmit={(e) => { e.preventDefault(); run("Edit", async () => { const r = await updateIdeaField(idea.id, f.key, draft); if (r.ok) setEditing(null); return r; }); }}>
                  <textarea value={draft} onChange={(e) => setDraft(e.target.value)} rows={3} className="w-full rounded-[var(--radius)] border border-[var(--input)] bg-[var(--surface)] p-3 t-body" aria-label={f.title} />
                  <p className="t-metadata tabular text-[var(--text-secondary)]">{f.key === "throughline"
                    ? `${wordCount(draft)} of ${TEMPLATES.hook.maxWords} words`
                    : `${draft.length} of ${IDEA_FIELD_MAX_CHARS} characters`}</p>
                  <div className="flex gap-2"><Button size="sm" type="submit" loading={pending}>Save as my words</Button><Button size="sm" type="button" variant="ghost" onClick={() => setEditing(null)}>Cancel</Button></div>
                </form>
              ) : (
                <div className="flex flex-col gap-2">
                  <p className="t-body whitespace-pre-wrap">{v || <span className="text-[var(--text-muted)]">Nothing here yet.</span>}</p>
                  {f.key === "throughline" && tl && (
                    <ul className="flex flex-col gap-1 rounded-[var(--radius)] bg-[var(--surface)] p-2">
                      {[tl.recommended, ...tl.alternatives].map((opt, k) => (
                        <li key={k} className="flex items-start justify-between gap-2 t-compact"><span>{opt}</span><Button size="sm" variant="ghost" onClick={() => run("Edit", async () => { const r = await updateIdeaField(idea.id, "throughline", opt, "llm"); if (r.ok) setTl(null); return r; })}>Use</Button></li>
                      ))}
                    </ul>
                  )}
                  <div><Button size="sm" variant="ghost" onClick={() => { setEditing(f.key); setDraft(v); }}>Edit</Button></div>
                  {f.key === "throughline" && builder && (
                    <div className="flex flex-col gap-2">
                      <div><Button size="lg" variant="secondary" aria-expanded={blanksOpen} aria-controls={blanksId} onClick={() => setBlanksOpen((o) => !o)}>Build it with blanks</Button></div>
                      {blanksOpen && (
                        <div id={blanksId}>
                          <HookBuilderCard talkId={idea.talk_id} ideaId={idea.id} saved={builder.hook} current={idea.throughline ?? ""}
                            onUsed={(s) => { if (rubricScores(idea.score).length > 0 && s !== idea.throughline) setNotice(CLEARED); router.refresh(); }} />
                        </div>
                      )}
                      {idea.status !== "archived" && (
                        <FieldTools talkId={idea.talk_id} fieldKey={ideaFieldKey(idea.id)} label="Your idea in one sentence" value={v} maxWords={15} disabled={pending}
                          onApply={(text, source) => run("Edit", () => updateIdeaField(idea.id, "throughline", text, source === "member" ? "user" : "llm"))} />
                      )}
                    </div>
                  )}
                </div>
              )}
            </AIDraftBlock>
          );
        })}

        {idea.score?.flags && idea.score.flags.length > 0 && (
          <Card className="flex flex-col gap-2">
            <h2 className="t-section">Content guideline flags</h2>
            {idea.score.flags.map((fl, k) => <LinterFlag key={k} flag={fl} />)}
          </Card>
        )}

        <Card className="flex flex-col gap-3">
          <div className="flex items-center justify-between"><h2 className="t-section">Expansion</h2><Button size="sm" variant="secondary" loading={pending} onClick={() => run("Idea Expansion", () => expandIdea(idea.id))}>{expansion ? "Develop it again" : "Develop this idea with our system"}</Button></div>
          <AiActionNote>Takes about a minute.</AiActionNote>
          {expansion ? (
            <div className="flex flex-col gap-3 t-body">
              <p><span className="t-label text-[var(--text-muted)]">Thesis</span><br />{expansion.thesis}</p>
              <p><span className="t-label text-[var(--text-muted)]">Why it matters</span><br />{expansion.why_it_matters}</p>
              <div><span className="t-label text-[var(--text-muted)]">Key points</span><ul className="list-disc pl-5">{expansion.key_points.map((k, i) => <li key={i}>{k}</li>)}</ul></div>
              <div><span className="t-label text-[var(--text-muted)]">Story candidates</span>
                <ul className="flex flex-col gap-2">{expansion.story_candidates.map((s, i) => <li key={i} className="rounded-[var(--radius)] bg-[var(--surface-2)] p-2 t-compact"><strong>{s.moment}</strong> {s.sensory_detail} <em>{s.change}</em></li>)}</ul></div>
              {expansion.contrast && <p><span className="t-label text-[var(--text-muted)]">What is / what could be</span><br />{expansion.contrast.what_is} → {expansion.contrast.what_could_be}</p>}
              {expansion.evidence_to_find.length > 0 && <div><span className="t-label text-[var(--text-muted)]">Evidence to find</span><ul className="list-disc pl-5">{expansion.evidence_to_find.map((k, i) => <li key={i}>{k}</li>)}</ul></div>}
            </div>
          ) : <p className="t-compact text-[var(--text-secondary)]">Thesis, why it matters, key points, three story candidates and the evidence still to find. Written from your idea and your interview only.</p>}
        </Card>
      </div>

      <aside className="flex flex-col gap-4 lg:sticky lg:top-20 lg:self-start">
        <Card className="flex flex-col gap-3">
          <div className="flex items-center justify-between"><h2 className="t-section">Scorecard</h2>{total && <span className="t-title tabular">{total.total}/{total.max}</span>}</div>
          <RubricRow score={idea.score} />
          {!total && <p className="t-compact text-[var(--warning-text)]">Not scored. A score that was made for earlier wording is cleared when you change the idea. Press Score again.</p>}
          {Array.isArray(idea.score?.fixes) && idea.score.fixes.length ? <div><h3 className="t-label text-[var(--text-muted)]">Most useful fixes</h3><ul className="list-disc pl-5 t-compact">{idea.score.fixes.map((f, i) => <li key={i}>{f}</li>)}</ul></div> : null}
          <details><summary className="t-compact cursor-pointer py-3">Why these scores</summary>
            <ul className="mt-2 flex flex-col gap-2 t-compact">{rubricScores(idea.score).map((s) => <li key={s.criterion}><strong>{RUBRIC[s.criterion - 1]?.name}</strong> Level {s.level} of 4: {s.reason}</li>)}</ul></details>
          <Button size="sm" variant="secondary" loading={pending} onClick={() => run("Scorecard", () => rescoreIdea(idea.id))}>Score again</Button>
          {scorecardsLeft !== null && <AiActionNote>{scorecardsLeft === 0 ? "No scorecards left this month." : scorecardsLeft === 1 ? "Uses your last scorecard this month." : `Uses 1 of your ${scorecardsLeft} remaining scorecards this month.`}</AiActionNote>}
        </Card>

        <Card className="flex flex-col gap-3">
          {idea.status === "locked" ? (
            <>
              <p className="t-body">This is the idea your talk is built on. Later steps read only this.</p>
              <UnlockButton talkId={idea.talk_id} onDone={() => router.refresh()} />
            </>
          ) : (
            <>
              {verdict.ok ? <p className="t-compact text-[var(--text-secondary)]">Locking makes this the idea every later step reads. The Event Finder comes next.</p>
                : <p className="t-compact text-[var(--warning-text)]">{verdict.message}</p>}
              {!verdict.ok && verdict.code === "IDEA_NEEDS_WORK" && (
                <div className="flex flex-col gap-2">
                  {!showOverride ? <Button size="sm" variant="ghost" onClick={() => setShowOverride(true)}>Lock it anyway</Button> : (
                    <label className="t-compact">Why lock it anyway? (20 characters at least)
                      <textarea value={override} onChange={(e) => setOverride(e.target.value)} rows={2} className="mt-1 w-full rounded-[var(--radius)] border border-[var(--input)] bg-[var(--surface)] p-2 t-body" />
                      <span className="t-metadata tabular text-[var(--text-muted)]">{override.trim().length} / 20</span>
                    </label>
                  )}
                </div>
              )}
              <Button variant="milestone" disabled={!canLock || !verdict.ok} loading={pending} onClick={() => run("Idea Lock", () => lockIdea(idea.id, override || undefined))}>Lock this idea</Button>
              {!canLock && <p className="t-metadata text-[var(--text-muted)]">Another idea is locked on this talk. Unlock it first.</p>}
            </>
          )}
        </Card>
      </aside>
    </div>
    {idea.status === "locked" && <StepFooter back={{ href: "/today", label: "Today" }} next={{ href: "/find/events", label: "find events that fit it" }} />}
    </>
  );
}
