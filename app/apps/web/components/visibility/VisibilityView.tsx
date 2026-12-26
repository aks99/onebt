"use client";
import { useId, useRef, useState } from "react";
import { Button } from "@onebigtalk/ui";
import { MsgBanner, inputClass, taClass, type Msg } from "@/components/amplify/shared";
import { SaveStatus, type SaveState } from "@/components/ui/SaveStatus";
import { AiActionNote } from "@/components/ui/AiActionNote";
import { StepFooter } from "@/components/ui/StepFooter";
import { useServerState } from "@/components/ui/useServerState";
import { useUnsavedWarning } from "@/components/ui/useUnsavedWarning";
import { DraftDisclosure } from "@/components/workspace/DraftDisclosure";
import { reviewVisibility, runVisibilityChecks, saveSelfAudit, saveVisibilityLinks } from "@/app/(app)/journey/visibility/actions";
import { GENERIC_ERROR, aiNote } from "@/lib/ui/copy";
import {
  ANSWERS, ANSWER_LABELS, PILLAR_KEYS, PILLAR_LABELS, PILLAR_POINTS, SELF_AUDIT, basisMark, canReview, formatWhen, linksEqual, scoreVisibility, systemLines, validateLinks,
  type Answer, type Links, type Snapshot,
} from "@/lib/workspace/visibility";

// The Visibility Score screen (plan 5.5, owner decision 5A). Our system reads only the links the member saves here.
// Everything it cannot read is a question the member answers, saved as it is answered. The score and the pillars come
// from the server; this file only shows them.

const TIP = "Search your own name in a private window, so your usual results do not change what you see.";
const READS = "Our system reads only the links you save here: your own website and one talk link, 5 pages at most in one check. It does not use a search engine, and it never opens LinkedIn.";

type Ui = Record<string, { value: Answer | null; status: SaveState }>;
const linesOf = (text: string) => text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

export function VisibilityView({ talkId, snapshot, suggestions, hasName, hasIdea }: { talkId: string; snapshot: Snapshot; suggestions: Links | null; hasName: boolean; hasIdea: boolean }) {
  const id = useId();
  const [snap, setSnap] = useServerState(snapshot, snapshot.updatedAt);
  const start = snap.links.website || snap.links.pages.length || snap.links.talk ? snap.links : suggestions ?? snap.links;
  const [website, setWebsite] = useState(start.website);
  const [pagesText, setPagesText] = useState(start.pages.join("\n"));
  const [talk, setTalk] = useState(start.talk);
  const [linksState, setLinksState] = useState<SaveState>("idle");
  const [linksMsg, setLinksMsg] = useState<Msg>(null);
  const [checking, setChecking] = useState(false);
  const [checkMsg, setCheckMsg] = useState<Msg>(null);
  const [reviewing, setReviewing] = useState(false);
  const [reviewMsg, setReviewMsg] = useState<Msg>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [ui, setUi] = useState<Ui>({});
  const busy = useRef({ links: false, check: false, review: false });

  const typed = { website: website.trim(), pages: linesOf(pagesText), talk: talk.trim() };
  const parsed = validateLinks(typed);
  const linksDirty = !(parsed.ok && linksEqual(parsed.links, snap.links));
  const prefilled = !!suggestions && linksDirty && !snap.links.website && !snap.links.talk && !snap.links.pages.length && website === suggestions.website && talk === suggestions.talk;
  const anyUnsaved = linksDirty && !prefilled && (website || pagesText || talk) ? true : Object.values(ui).some((u) => u.status === "error");
  useUnsavedWarning(anyUnsaved);

  const answerOf = (qid: string): Answer | null => ui[qid]?.value ?? snap.selfAudit[qid] ?? null;
  const answeredCount = SELF_AUDIT.filter((q) => answerOf(q.id)).length;
  const hasLink = !!(snap.links.website || snap.links.talk);
  const ctx = { hasName, hasIdea };

  async function saveLinks() {
    if (busy.current.links) return;
    busy.current.links = true; setLinksState("saving"); setLinksMsg(null);
    try {
      const r = await saveVisibilityLinks(talkId, typed).catch(() => ({ ok: false as const, code: "TRY_AGAIN", message: GENERIC_ERROR }));
      if (!r.ok || !r.data) { setLinksState("idle"); setLinksMsg({ code: r.ok ? "TRY_AGAIN" : r.code, message: r.ok ? GENERIC_ERROR : r.message }); return; }
      const saved = r.data.snapshot;
      setSnap(saved);
      setWebsite(saved.links.website); setPagesText(saved.links.pages.join("\n")); setTalk(saved.links.talk);
      setLinksState("saved");
    } finally { busy.current.links = false; }
  }

  async function check() {
    if (busy.current.check) return;
    busy.current.check = true; setChecking(true); setCheckMsg(null);
    try {
      const r = await runVisibilityChecks(talkId).catch(() => ({ ok: false as const, code: "TRY_AGAIN", message: GENERIC_ERROR }));
      if (!r.ok || !r.data) { setCheckMsg({ code: r.ok ? "TRY_AGAIN" : r.code, message: r.ok ? GENERIC_ERROR : r.message }); return; }
      setSnap(r.data.snapshot);
    } finally { busy.current.check = false; setChecking(false); }
  }

  async function answer(qid: string, value: Answer) {
    setUi((u) => ({ ...u, [qid]: { value, status: "saving" } }));
    const r = await saveSelfAudit(talkId, { [qid]: value }).catch(() => ({ ok: false as const, code: "TRY_AGAIN", message: GENERIC_ERROR }));
    if (!r.ok || !r.data) { setUi((u) => ({ ...u, [qid]: { value, status: "error" } })); return; }
    const server = r.data.snapshot;
    // Answers still on their way are not in this snapshot, so the answers already shown are kept and the score is worked out from all of them.
    setSnap((prev) => {
      const selfAudit = { ...prev.selfAudit, ...server.selfAudit };
      const s = scoreVisibility(server.automated, selfAudit);
      return { ...server, selfAudit, pillars: s.pillars, score: s.score };
    });
    setUi((u) => ({ ...u, [qid]: { value: null, status: "saved" } }));
  }

  async function review() {
    if (busy.current.review) return;
    busy.current.review = true; setReviewing(true); setReviewMsg(null); setNotice(null);
    try {
      const r = await reviewVisibility(talkId).catch(() => ({ ok: false as const, code: "TRY_AGAIN", message: GENERIC_ERROR }));
      if (!r.ok || !r.data) { setReviewMsg({ code: r.ok ? "TRY_AGAIN" : r.code, message: r.ok ? GENERIC_ERROR : r.message }); return; }
      // Only the review is taken from this answer; the score on screen is not touched.
      setSnap((prev) => ({ ...prev, review: r.data!.snapshot.review }));
      setNotice(r.data.notice);
    } finally { busy.current.review = false; setReviewing(false); }
  }

  const readyToReview = canReview(snap.automated, snap.selfAudit) || answeredCount >= 6;
  const stale = !!snap.review && snap.review.basedOn.mark !== basisMark(snap.checkedAt, snap.selfAudit);
  const history = [...snap.history].reverse().slice(0, 6);

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-2">
        <h1 className="t-page-title">Visibility Score</h1>
        <p className="t-lede">Curators are looking you up before they invite you. What do they find?</p>
        <p className="t-compact text-[var(--text-secondary)]">{READS}</p>
        <p className="t-compact text-[var(--text-secondary)]">{TIP}</p>
      </div>

      <section aria-labelledby={`${id}-links`} className="paper flex flex-col gap-3 rounded-[var(--radius)] border border-[var(--border)] p-3 sm:p-4">
        <h2 id={`${id}-links`} className="t-section">Your links</h2>
        {prefilled && <p className="t-compact text-[var(--text-secondary)]">These come from your one-sheet and Pitch Pack. Nothing is saved until you press Save links.</p>}
        <div className="flex flex-col gap-1">
          <label htmlFor={`${id}-w`} className="t-label">Your website</label>
          <input id={`${id}-w`} type="text" inputMode="url" autoComplete="url" maxLength={500} value={website} onChange={(e) => { setWebsite(e.target.value); setLinksState("idle"); }} className={inputClass} />
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor={`${id}-p`} className="t-label">More pages on your website</label>
          <p id={`${id}-ph`} className="t-metadata text-[var(--text-secondary)]">One address per line, up to 3, all on your own website.</p>
          <textarea id={`${id}-p`} aria-describedby={`${id}-ph`} rows={3} value={pagesText} onChange={(e) => { setPagesText(e.target.value); setLinksState("idle"); }} className={`${taClass} [overflow-wrap:anywhere]`} />
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor={`${id}-t`} className="t-label">A talk or speaking clip</label>
          <p id={`${id}-th`} className="t-metadata text-[var(--text-secondary)]">A YouTube, Vimeo or TED link.</p>
          <input id={`${id}-t`} type="text" inputMode="url" aria-describedby={`${id}-th`} maxLength={500} value={talk} onChange={(e) => { setTalk(e.target.value); setLinksState("idle"); }} className={inputClass} />
        </div>
        {linksMsg && <MsgBanner msg={linksMsg} what="Saving your links" onClear={() => setLinksMsg(null)} />}
        <div className="flex flex-wrap items-center gap-3">
          <Button size="lg" variant="secondary" loading={linksState === "saving"} onClick={saveLinks} disabled={!linksDirty}>Save links</Button>
          <SaveStatus state={linksState} savedText="✓ Links saved" />
        </div>
      </section>

      <section aria-labelledby={`${id}-check`} className="flex flex-col gap-2">
        <h2 id={`${id}-check`} className="t-section">Check your pages</h2>
        {checkMsg && <MsgBanner msg={checkMsg} what="Checking your pages" onClear={() => setCheckMsg(null)} />}
        <div className="flex flex-wrap items-center gap-3">
          <Button size="lg" loading={checking} loadingLabel="Checking…" disabled={!hasLink || linksDirty} onClick={check} aria-describedby={`${id}-checkhint`}>{snap.checkedAt ? "Check again" : "Check my pages"}</Button>
          {snap.checkedAt && <span className="t-compact text-[var(--text-secondary)]">Last checked {formatWhen(snap.checkedAt)}</span>}
        </div>
        <p id={`${id}-checkhint`} className="t-compact text-[var(--text-secondary)]">{!hasLink ? "Save a link first." : linksDirty ? "Save your links first. A check reads the saved ones." : "This reads your saved links, and takes a few seconds."}</p>
        <p role="status" className="t-compact text-[var(--text-secondary)]">{checking ? "Reading your pages…" : ""}</p>
      </section>

      <section aria-labelledby={`${id}-score`} className="flex flex-col gap-2 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-3 sm:p-4">
        <h2 id={`${id}-score`} className="t-label tracking-wide text-[var(--text-secondary)]">YOUR SCORE</h2>
        {snap.score !== null
          ? <p data-score className="t-page-title tabular">{snap.score} out of 100</p>
          : <p data-score className="t-lede">No score yet. Check your pages or answer the questions below.</p>}
        <p className="t-compact text-[var(--text-secondary)]">Four parts of 25 points each. Our system checks what it can read from your links, and you answer the rest.</p>
      </section>

      {PILLAR_KEYS.map((k) => {
        const p = snap.pillars[k], lines = systemLines(k, snap.automated, snap.links, ctx), qs = SELF_AUDIT.filter((q) => q.pillar === k);
        return (
          <section key={k} aria-labelledby={`${id}-${k}`} className="flex flex-col gap-3 rounded-[var(--radius)] border border-[var(--border)] p-3 sm:p-4">
            <div className="flex flex-wrap items-baseline justify-between gap-x-3">
              <h2 id={`${id}-${k}`} className="t-section">{PILLAR_LABELS[k]}</h2>
              <p className="t-body tabular">{p.total} out of {PILLAR_POINTS}</p>
            </div>
            <div aria-hidden="true" className="h-2 w-full overflow-hidden rounded-full bg-[var(--surface-2)]"><div className="h-full bg-[var(--text-secondary)]" style={{ width: `${Math.round((p.total / PILLAR_POINTS) * 100)}%` }} /></div>
            <p className="t-compact text-[var(--text-secondary)]">Our system: {p.system}. Your own check: {p.self}.</p>

            <div className="flex flex-col gap-2">
              <h3 className="t-label tracking-wide">Checked by our system</h3>
              <ul className="flex flex-col gap-2">
                {lines.map((l) => (
                  <li key={l.id} data-check={l.id} data-state={l.state} className="flex flex-col gap-0.5 t-compact [overflow-wrap:anywhere]">
                    <span><span className="font-medium">{l.state === "yes" ? "Met" : l.state === "no" ? "Not met" : "Not checked yet"}: </span>{l.label}. <span className="tabular text-[var(--text-secondary)]">{l.points} of {l.max} points.</span></span>
                    <span className="text-[var(--text-secondary)]">{l.text}</span>
                  </li>
                ))}
              </ul>
            </div>

            <div className="flex flex-col gap-3">
              <h3 className="t-label tracking-wide">Your own check</h3>
              {qs.map((q) => {
                const cur = answerOf(q.id), st = ui[q.id]?.status ?? "idle";
                return (
                  <fieldset key={q.id} className="flex min-w-0 flex-col gap-2">
                    <legend className="t-body [overflow-wrap:anywhere]">{q.question}</legend>
                    <div className="flex flex-wrap gap-2">
                      {ANSWERS.map((a) => (
                        <label key={a} className="inline-flex min-h-11 min-w-11 cursor-pointer items-center gap-2 rounded-[var(--radius)] border border-[var(--border)] px-3 t-body has-[:checked]:border-[var(--text)] has-[:checked]:bg-[var(--surface-2)]">
                          <input type="radio" name={`${id}-${q.id}`} value={a} checked={cur === a} onChange={() => void answer(q.id, a)} className="h-5 w-5" />
                          {ANSWER_LABELS[a]}
                        </label>
                      ))}
                    </div>
                    <div className="flex flex-wrap items-center gap-x-3">
                      {!cur && <span className="t-metadata text-[var(--text-secondary)]">Not answered</span>}
                      <SaveStatus state={st} errorText="Not saved. Your answer is kept here." />
                      {st === "error" && ui[q.id]?.value && <Button size="sm" variant="secondary" className="min-h-11" onClick={() => void answer(q.id, ui[q.id].value as Answer)}>Try saving again</Button>}
                    </div>
                  </fieldset>
                );
              })}
            </div>
          </section>
        );
      })}

      <section aria-labelledby={`${id}-view`} className="flex flex-col gap-3">
        <h2 id={`${id}-view`} className="t-section">What a curator would see</h2>
        {reviewMsg && <MsgBanner msg={reviewMsg} what="Reading your pages" onClear={() => setReviewMsg(null)} />}
        {notice && <p className="t-compact rounded-[var(--radius)] bg-[var(--surface-2)] p-3 text-[var(--text-secondary)]">{notice}</p>}
        {snap.review && (
          <DraftDisclosure title="What a curator would see" summary={stale ? "Your checks or answers have changed since this was written." : "Written from your latest check and answers."} defaultOpen>
            <div className="flex flex-col gap-3 [overflow-wrap:anywhere]">
              <p className="t-body">{snap.review.headline}</p>
              <ul className="flex flex-col gap-1">{snap.review.pillars.map((p) => <li key={p.key}><span className="font-medium">{PILLAR_LABELS[p.key]}: </span>{p.finding}</li>)}</ul>
              {snap.review.fixes.length > 0 && <h3 className="t-label tracking-wide">{snap.review.fixes.length === 3 ? "Three fixes" : "What to fix"}</h3>}
              <ol className="list-decimal pl-5">{snap.review.fixes.map((f, i) => <li key={i}><span className="font-medium">{PILLAR_LABELS[f.pillar]}: </span>{f.text}</li>)}</ol>
            </div>
          </DraftDisclosure>
        )}
        <div className="flex flex-col gap-2">
          <div><Button size="lg" variant="secondary" loading={reviewing} loadingLabel="Reading…" disabled={!readyToReview} onClick={review}>Tell me what a curator would see</Button></div>
          <AiActionNote>{aiNote({})}</AiActionNote>
          {!readyToReview && <p className="t-compact text-[var(--text-secondary)]">Check your pages, or answer at least 6 of the questions, first.</p>}
        </div>
      </section>

      {history.length > 0 && (
        <section aria-labelledby={`${id}-hist`} className="flex flex-col gap-2">
          <h2 id={`${id}-hist`} className="t-section">Earlier checks</h2>
          <ul className="flex flex-col gap-1 t-compact">{history.map((h, i) => <li key={`${h.at}-${i}`}>{formatWhen(h.at)}: <span className="tabular">{h.score} out of 100</span></li>)}</ul>
        </section>
      )}

      <StepFooter back={{ href: "/journey", label: "Your journey" }} next={{ href: "/journey/plan", label: "30-Day Stage Plan" }} />
    </div>
  );
}

/** For a member whose plan ended: the last score, read only. Nothing here sends anything. */
export function VisibilityReadOnly({ snapshot }: { snapshot: Snapshot }) {
  if (snapshot.score === null) return null;
  return (
    <div data-visibility-readonly className="flex flex-col gap-2">
      <p className="t-section tabular">{snapshot.score} out of 100</p>
      <ul className="flex flex-col gap-1 t-compact">{PILLAR_KEYS.map((k) => <li key={k}>{PILLAR_LABELS[k]}: <span className="tabular">{snapshot.pillars[k].total} out of {PILLAR_POINTS}</span></li>)}</ul>
      {snapshot.checkedAt && <p className="t-metadata text-[var(--text-secondary)]">Last checked {formatWhen(snapshot.checkedAt)}</p>}
    </div>
  );
}
