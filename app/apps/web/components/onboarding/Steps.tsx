"use client";
import Link from "next/link";
import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button, Card, cx, usDate } from "@onebigtalk/ui";
import { startTalk, logExistingApplication, trackEvent } from "@/app/onboarding/actions";
import { pickIdea } from "@/app/(app)/find/idea-lab/actions";
import { validateThreeQuestions, validateExistingApplication, todayIso, type OnboardingPath, type ThreeQuestions, type ExistingApplication } from "@/lib/onboarding/validate";
import { totalScore, rubricScores, RUBRIC, type StoredIdeaScore } from "@/lib/find/ideaRules";
import { Gate, gateFor } from "@/components/Gate";
import { OFFICIAL_LINK_HINT } from "@/lib/amplify/rules";
import { COUNTRIES_US_FIRST } from "@/lib/onboarding/countries";
import { afterAnswersHref, continueLabel } from "@/lib/onboarding/steps";
import { StepLine } from "@/components/onboarding/StepLine";
import { ErrorNote } from "@/components/ui/ErrorNote";
import { SelectedMark } from "@/components/ui/optionCard";

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

const input = "h-11 w-full rounded-[var(--radius)] border border-[var(--input)] bg-[var(--surface)] px-3 t-body";

// S1.1 + S1.2: pick a path, then three questions (plus the invited or published extras).
// `editing` is "Change my answers" from a later step: the saved answers are filled in, the path can be chosen again, and
// saving updates the talk the member already has (A1-L1). Until onboarding ends, another path moves the talk to it.
export function PathAndQuestions({ initialPath, thisYear = new Date().getUTCFullYear(), editing = false, initial }: { initialPath?: OnboardingPath; thisYear?: number; editing?: boolean; initial?: ThreeQuestions }) {
  const [path, setPath] = useState<OnboardingPath | null>(initialPath ?? null);
  const [q, setQ] = useState<ThreeQuestions>(initial ?? { expertise: "", city: "", countryCode: "", targetMonth: null });
  const [notSure, setNotSure] = useState(!initial?.targetMonth);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();
  const set = <K extends keyof ThreeQuestions>(k: K, v: ThreeQuestions[K]) => setQ((x) => ({ ...x, [k]: v }));
  // The two selects compose the same "YYYY-MM" value the month input did. Half a choice stays invalid, so it is
  // explained and never saved as "not sure".
  const [yy = "", mm = ""] = (q.targetMonth ?? "").split("-");
  // Choosing either one is an answer, so "Not sure yet" unticks itself. Clearing both leaves the box as it was.
  const setMonthYear = (m: string, y: string) => { set("targetMonth", m || y ? `${y}-${m}` : null); if (m || y) setNotSure(false); };
  // A saved month outside the next four years stays selectable.
  const years = Array.from({ length: 4 }, (_, i) => String(thisYear + i));
  if (yy && !years.includes(yy)) years.push(yy);
  years.sort();

  if (!path) {
    const options: { key: OnboardingPath; title: string; sub: string }[] = [
      { key: "apply", title: "I want to apply for a stage", sub: "The full journey: one idea, the right events, applications tracked to outcome." },
      { key: "invited", title: "I've been invited to speak", sub: "Fast track to writing: event name, date, slot length." },
      { key: "published", title: "My talk is published", sub: "Launch mode: turn the published talk into assets and reach." },
    ];
    return (
      <div className="flex flex-col gap-4">
        <StepLine path={null} current="path" />
        <h1 id="path-heading" className="t-page-title">What brings you here?</h1>
        {/* "Choose one" is said in words and tied to the group, so a screen reader hears it with the three choices. */}
        <div role="group" aria-labelledby="path-heading" aria-describedby="path-cue" className="flex flex-col gap-2">
          <p id="path-cue" className="t-compact font-medium">Choose one of these three.</p>
          <div className="grid gap-3 sm:grid-cols-3">
            {options.map((o) => {
              const current = initialPath === o.key;
              return (
                <button key={o.key} type="button" aria-pressed={current || undefined} onClick={() => setPath(o.key)} className="flex min-h-[120px] flex-col items-start gap-1 rounded-[var(--radius-card)] border border-[var(--border-strong)] bg-[var(--surface)] p-4 text-left hover:border-[var(--text)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--focus)]">
                  <span className="t-section"><SelectedMark selected={current} />{o.title}</span><span className="t-compact text-[var(--text-secondary)]">{o.sub}</span>
                  {current && <span className="t-metadata font-medium">Your current choice</span>}
                </button>
              );
            })}
          </div>
        </div>
      </div>
    );
  }

  return (
    <form className="flex flex-col gap-4" onSubmit={(e) => {
      e.preventDefault(); const errs = validateThreeQuestions(path, q);
      // The box is unticked but nothing is chosen: say so, rather than saving "not sure" under an empty box.
      if (path === "apply" && !notSure && !q.targetMonth) errs.targetMonth = "Choose a month and a year, or tick Not sure yet.";
      setErrors(errs); setMsg(null); if (Object.keys(errs).length) return;
      // An answer the server refused is explained at its own field; anything else is said above the button.
      start(async () => { const r = await startTalk(path, q); if (!r.ok) { if (r.detail) setErrors(r.detail as Record<string, string>); else setMsg(r.message); } else if (editing) router.push(afterAnswersHref(path)); else router.refresh(); });
    }}>
      <StepLine path={path} current="path" />
      <div className="flex flex-wrap gap-x-4">
        {editing && <Link href={afterAnswersHref(initialPath ?? path)} className="inline-flex min-h-11 items-center t-compact text-[var(--text-secondary)] underline">← Leave my answers as they were</Link>}
        <button type="button" className="inline-flex min-h-11 items-center t-compact text-[var(--text-secondary)] underline" onClick={() => setPath(null)}>{editing ? "Choose a different starting point" : "← Change path"}</button>
      </div>
      <h1 className="t-page-title">{path === "apply" ? "Three questions" : "A few questions"}</h1>
      <p className="t-compact text-[var(--text-secondary)]">Everything else is asked when it is needed.</p>
      <Field label="Your expertise in one line" error={errors.expertise}><input className={input} value={q.expertise} maxLength={120} onChange={(e) => set("expertise", e.target.value)} placeholder="for example: patient safety in surgical teams" autoFocus /></Field>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="City" error={errors.city}><input className={input} value={q.city} onChange={(e) => set("city", e.target.value)} /></Field>
        <Field label="Country" error={errors.countryCode}><select className={input} value={q.countryCode} autoComplete="country" onChange={(e) => set("countryCode", e.target.value)}><option value="">Pick a country</option>{COUNTRIES_US_FIRST.map(([code, name]) => <option key={code} value={code}>{name}</option>)}</select></Field>
      </div>
      {/* Only asked on the apply path: an invited speaker gives the event date below, and a published talk is already given. */}
      {path === "apply" && <fieldset className="flex flex-col gap-1 t-compact">
        <legend className="mb-1">When would you like to give the talk?</legend>
        <div className="flex flex-wrap items-center gap-3">
          <select aria-label="Month" className={cx(input, "sm:w-44")} value={mm} onChange={(e) => setMonthYear(e.target.value, yy)}><option value="">Month</option>{MONTHS.map((n, i) => <option key={n} value={String(i + 1).padStart(2, "0")}>{n}</option>)}</select>
          <select aria-label="Year" className={cx(input, "sm:w-32")} value={yy} onChange={(e) => setMonthYear(mm, e.target.value)}><option value="">Year</option>{years.map((y) => <option key={y} value={y}>{y}</option>)}</select>
          <label className="flex min-h-11 items-center gap-2 t-compact"><input type="checkbox" checked={notSure} onChange={(e) => { setNotSure(e.target.checked); if (e.target.checked) set("targetMonth", null); }} className="h-6 w-6" /> Not sure yet</label>
        </div>
        {errors.targetMonth && <ErrorNote>{errors.targetMonth}</ErrorNote>}
      </fieldset>}
      {path === "invited" && (
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Event name" error={errors.eventName}><input className={input} value={q.eventName ?? ""} onChange={(e) => set("eventName", e.target.value)} /></Field>
          <Field label="Event date" error={errors.eventDate}><input type="date" className={input} value={q.eventDate ?? ""} onChange={(e) => set("eventDate", e.target.value)} /></Field>
          <Field label="Slot length (minutes)" error={errors.slotMinutes}><input type="number" min={3} max={18} className={input} value={q.slotMinutes ?? ""} onChange={(e) => set("slotMinutes", Number(e.target.value))} /></Field>
        </div>
      )}
      {path === "published" && <Field label="Link to the published talk" hint={OFFICIAL_LINK_HINT} error={errors.publishedUrl}><input className={input} inputMode="url" value={q.publishedUrl ?? ""} onChange={(e) => set("publishedUrl", e.target.value)} placeholder="https://" /></Field>}
      {msg && <ErrorNote>{msg}</ErrorNote>}
      <div><Button type="submit" loading={pending}>{continueLabel(path, "path")}</Button></div>
    </form>
  );
}

function Field({ label, hint, error, children }: { label: string; hint?: string; error?: string; children: React.ReactNode }) {
  // The error sits beside the label, not inside it: a boxed note is a paragraph, which a label cannot hold.
  return <div className="flex flex-col gap-1 t-compact"><label className="flex flex-col gap-1">{label}{children}{hint && !error && <span className="t-metadata text-[var(--text-secondary)]">{hint}</span>}</label>{error && <ErrorNote>{error}</ErrorNote>}</div>;
}

export interface MatchRow { id: string; name: string; city: string | null; country_code: string | null; theme: string | null; application_deadline: string | null; event_date: string | null; reasons: string[]; tracked: boolean }
// A stored score is not always a full scorecard: an unscored idea that was edited holds only field authorship.
export interface OnboardingIdea { id: string; title_working: string | null; throughline: string | null; score: StoredIdeaScore | null }

// S1.4: pick one idea (no lock yet). The three matches are the next step, SaveEvents.
export function PickAndMatch({ ideas, path, initialPicked = null }: { ideas: OnboardingIdea[]; path: OnboardingPath; initialPicked?: string | null }) {
  const [picked, setPicked] = useState<string | null>(initialPicked);
  const [ideaMsg, setIdeaMsg] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const NUMBER_WORDS = ["", "One idea", "Two ideas", "Three ideas", "Four ideas", "Five ideas"];
  const next = path === "apply" ? "/onboarding?step=events" : "/onboarding?step=expect";
  return (
    <div className="flex flex-col gap-6" aria-busy={pending || undefined}>
      <section className="flex flex-col gap-3">
        <StepLine path={path} current="pick" canChange />
        <h1 className="t-page-title">{NUMBER_WORDS[ideas.length] ?? "Your ideas"}, scored. {ideas.length === 1 ? "Pick it if you would fight for it." : "Pick the one you would fight for."}</h1>
        <ul className="grid gap-3 sm:grid-cols-2">
          {ideas.map((i) => { const t = totalScore(i.score); const sel = picked === i.id; const scores = rubricScores(i.score); return (
            <li key={i.id}><Card className={cx("flex h-full flex-col gap-2", sel && "border-[var(--text)] bg-[var(--surface-2)] shadow-[inset_0_0_0_1px_var(--text)]")}>
              <div className="flex items-center justify-between"><span className="t-metadata text-[var(--ai-text)]">Our system's draft</span>{t && <span className="t-compact tabular">Score {t.total}/{t.max}</span>}</div>
              <h2 className={cx("t-section", sel && "font-medium")}><SelectedMark selected={sel} />{i.title_working}</h2><p className="t-compact text-[var(--text-secondary)]">{i.throughline}</p>
              <details className="t-compact">
                <summary className="inline-flex min-h-11 cursor-pointer items-center underline underline-offset-2">Why this idea</summary>
                {scores.length === 0 ? <p className="text-[var(--text-secondary)]">This idea has no scorecard yet. You can score it in the Idea Lab.</p> : (
                  <ul className="flex flex-col gap-1 pb-2 text-[var(--text-secondary)]">
                    {scores.map((c) => <li key={c.criterion}>{RUBRIC[c.criterion - 1]?.name ?? `Criterion ${c.criterion}`}: Level {c.level} of 4. {c.reason}</li>)}
                  </ul>
                )}
              </details>
              <div className="mt-auto flex gap-2 pt-2">
                <Button size="sm" variant={sel ? "milestone" : "secondary"} onClick={() => start(async () => { setIdeaMsg(null); const r = await pickIdea(i.id); if (r.ok) setPicked(i.id); else setIdeaMsg(r.message || "Could not pick that idea. Try again."); })} aria-pressed={sel}>{sel ? "Picked" : "Pick this"}</Button>
              </div>
            </Card></li>); })}
        </ul>
        {ideaMsg && <ErrorNote>{ideaMsg}</ErrorNote>}
        <p className="t-metadata text-[var(--text-muted)]">Picking marks your preference. Locking happens in the Idea Lab once the scorecard says it is ready.</p>
      </section>

      {!picked && <p className="t-compact text-[var(--text-secondary)]">You have not picked an idea yet. That is fine. You can pick one later in the Idea Lab.</p>}
      <div><Link href={next} className="inline-flex min-h-11 items-center rounded-[var(--radius)] bg-[var(--primary)] px-5 font-medium text-[var(--primary-foreground)]">{continueLabel(path, "pick")}</Link></div>
    </div>
  );
}

// Step 4 (apply path only, optional): three events that match, and a way to log applications already sent.
export function SaveEvents({ talkId, matches, showDeadlines, path, today, loadError = false }: { talkId: string; matches: MatchRow[]; showDeadlines: boolean; path: OnboardingPath; today?: string; loadError?: boolean }) {
  const [logged, setLogged] = useState<string[]>([]);
  const [msg, setMsg] = useState<{ code: string; message: string } | null>(null);
  const [logOpen, setLogOpen] = useState(false);
  const [pending, start] = useTransition();
  const [nowMs, setNowMs] = useState<number | null>(() => (today ? Date.parse(today + "T00:00:00Z") : null));
  useEffect(() => {
    if (!today) setNowMs(Date.now());
  }, [today]);
  const router = useRouter();
  const days = (iso: string) => nowMs === null ? null : Math.max(0, Math.ceil((new Date(iso + "T00:00:00Z").getTime() - nowMs) / 86400000));
  const inDays = (iso: string) => { const n = days(iso); return n === null ? null : n === 0 ? "today" : n === 1 ? "1 day" : `${n} days`; };
  const gate = msg ? gateFor(msg.code, msg.message, "Saving events") : null;
  return (
    <div className="flex flex-col gap-6" aria-busy={pending || undefined}>
      <section className="flex flex-col gap-3">
        <StepLine path={path} current="events" canChange />
        <h1 className="t-page-title">Three events that match</h1>
        {matches.length > 0 && <p className="t-compact text-[var(--text-secondary)]">Save for later keeps an event on your Saved events list with its deadline. You start the application from there when you are ready.</p>}
        {matches.length === 0 && loadError ? (
          <Card className="flex flex-col gap-3">
            <p role="alert" className="t-compact">We could not load the events just now. This is not a sign that there are none. Nothing was lost. You can try again, or continue and find events later in the Event Finder.</p>
            <div className="flex flex-wrap gap-3">
              <Button size="sm" variant="secondary" loading={pending} onClick={() => start(() => { router.refresh(); })}>Try again</Button>
              <Link href="/onboarding?step=expect" className="inline-flex min-h-11 items-center px-2 t-compact underline">{continueLabel(path, "events")}</Link>
            </div>
          </Card>
        ) : matches.length === 0 ? <Card><p className="t-compact text-[var(--text-secondary)]">No open calls in the catalogue right now. New events arrive every week; the Event Finder will show them.</p></Card> : (
          <ul className="flex flex-col gap-2">
            {matches.map((m) => (
              <li key={m.id}><Card className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex flex-col gap-1">
                  <span className="t-section">{m.name} <span className="t-compact text-[var(--text-secondary)]">{[m.city, m.country_code].filter(Boolean).join(", ")}</span></span>
                  <span className="t-compact text-[var(--text-secondary)]">Why: {m.reasons.join("; ")}</span>
                  {m.application_deadline && <span className="t-compact tabular">{(() => {
                    const d = days(m.application_deadline);
                    const rel = inDays(m.application_deadline);
                    if (showDeadlines) {
                      const dateStr = usDate(m.application_deadline);
                      return rel ? `Deadline ${dateStr} (${rel})` : `Deadline ${dateStr}`;
                    }
                    return d === null ? "Deadline (members see the date)" : `Deadline ${d === 0 ? "today" : `in ${rel}`} (members see the date)`;
                  })()}</span>}
                </div>
                <Button size="sm" variant={m.tracked ? "ghost" : "secondary"} disabled={m.tracked} onClick={() => start(async () => { const r = await trackEvent(talkId, m.id); if (!r.ok) setMsg(r); else router.refresh(); })}>{m.tracked ? "Saved" : "Save for later"}</Button>
              </Card></li>
            ))}
          </ul>
        )}
        {msg && (gate ? <Gate {...gate} onNotNow={() => setMsg(null)} /> : <ErrorNote>{msg.message}</ErrorNote>)}
        <details className="rounded-[var(--radius-card)] border border-[var(--border-strong)] bg-[var(--surface)] p-4">
          <summary className="inline-flex min-h-11 cursor-pointer items-center t-section">Already applied somewhere?</summary>
          <div className="mt-2 flex flex-col gap-2">
            <p className="t-compact text-[var(--text-secondary)]">Log each one in under a minute so your journey and applications are right from day one.</p>
            {logged.length > 0 && <p role="status" className="t-compact text-[var(--success-text)]">Logged: {logged.join(", ")}. {logged.length === 1 ? "It is" : "They are"} on your Applications board.</p>}
            {logOpen ? <ExistingApplicationForm talkId={talkId} onDone={(name) => { setLogOpen(false); if (name) { setLogged((l) => [...l, name]); router.refresh(); } }} /> : <div><Button size="sm" variant="secondary" onClick={() => setLogOpen(true)}>{logged.length ? "Log another" : "Log an application I sent"}</Button></div>}
          </div>
        </details>
      </section>

      <div className="flex flex-wrap items-center gap-3">
        <Link href="/onboarding" className="inline-flex min-h-11 items-center px-2 t-compact underline">Back</Link>
        <Link href="/onboarding?step=expect" className="inline-flex min-h-11 items-center rounded-[var(--radius)] bg-[var(--primary)] px-5 font-medium text-[var(--primary-foreground)]">{continueLabel(path, "events")}</Link>
      </div>
    </div>
  );
}

export function ExistingApplicationForm({ talkId, onDone }: { talkId: string; onDone: (loggedName?: string) => void }) {
  const [a, setA] = useState<ExistingApplication>({ eventName: "", appliedAt: "", followUpAt: "", outcome: "waiting", eventDate: "" });
  const [maxDate, setMaxDate] = useState<string | undefined>(undefined);
  useEffect(() => {
    const t = todayIso();
    setMaxDate(t);
    setA((x) => (x.appliedAt ? x : { ...x, appliedAt: t }));
  }, []);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState<{ code: string; message: string } | null>(null);
  const [pending, start] = useTransition();
  // A plan limit shows the upgrade notice, as it does when saving an event.
  const gate = msg ? gateFor(msg.code, msg.message, "Logging applications") : null;
  const set = <K extends keyof ExistingApplication>(k: K, v: ExistingApplication[K]) => setA((x) => ({ ...x, [k]: v }));
  return (
    <div className="flex flex-col gap-3">
    <form className="grid gap-3 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); const errs = validateExistingApplication(a); setErrors(errs); setMsg(null); if (Object.keys(errs).length) return;
      start(async () => { const r = await logExistingApplication(talkId, a); if (!r.ok) { setMsg(r); if (r.detail) setErrors(r.detail as Record<string, string>); } else onDone(a.eventName.trim()); }); }}>
      <Field label="Event" error={errors.eventName}><input className={input} value={a.eventName} onChange={(e) => set("eventName", e.target.value)} placeholder="TEDx event name" /></Field>
      <Field label="Applied on" error={errors.appliedAt}><input type="date" className={input} value={a.appliedAt} max={maxDate} onChange={(e) => set("appliedAt", e.target.value)} /></Field>
      <Field label="Follow-up date (optional)" error={errors.followUpAt}><input type="date" className={input} value={a.followUpAt ?? ""} onChange={(e) => set("followUpAt", e.target.value)} /></Field>
      <Field label="Outcome so far"><select className={input} value={a.outcome} onChange={(e) => set("outcome", e.target.value as ExistingApplication["outcome"])}><option value="waiting">Waiting to hear</option><option value="interview">Interview</option><option value="accepted">Accepted</option><option value="declined">Declined</option></select></Field>
      <Field label="Event date (optional)" error={errors.eventDate}><input type="date" className={input} value={a.eventDate ?? ""} onChange={(e) => set("eventDate", e.target.value)} /></Field>
      {msg && !gate && <ErrorNote className="sm:col-span-2">{msg.message}</ErrorNote>}
      <div className="flex gap-2 sm:col-span-2"><Button type="submit" size="sm" loading={pending}>Save</Button><Button type="button" size="sm" variant="ghost" onClick={() => onDone()}>Cancel</Button></div>
    </form>
    {/* Outside the form: the plan buttons in the notice must not submit it. */}
    {gate && <Gate {...gate} onNotNow={() => setMsg(null)} />}
    </div>
  );
}
