"use client";
import Link from "next/link";
import { useMemo, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button, Card, cx } from "@onebigtalk/ui";
import { useUnsavedWarning } from "@/components/ui/useUnsavedWarning";
import { onRadioGroupKeyDown, radioTabIndex } from "@/lib/ui/radiogroup";
import { fingerprint } from "@/lib/ui/serverState";
import { datePlanFromLaunch, generateCopyKit, generatePlan, generateUploadPack, saveCopyKit, savePlanText, saveUploadPack, setItemDoneById, setPublication, updateBio, useStandardPlan } from "@/app/(app)/amplify/actions";
import { KIT_BLOCKS, PHASE_LABEL, PUBLICATION, SECOND_TALK_GUARD, bioLine, complianceFlags, dueNow, hasKitCopy, insertLink, isDatedWhen, isOfficialUrl, isRelative, kitText, nextMondayOrTuesday, packBlock, packBlockMessage, parseTags, planProgress, publicationLabel, uploadPackChecks, uploadPackText, whenLabel, type CopyKit, type PlanItem, type PublicationState, type UploadPack } from "@/lib/amplify/rules";
import { Gate, gateFor } from "@/components/Gate";
import { AiActionNote } from "@/components/ui/AiActionNote";
import { ErrorNote } from "@/components/ui/ErrorNote";
import { InlineConfirm } from "@/components/ui/InlineConfirm";
import { StepFooter } from "@/components/ui/StepFooter";
import { WhatToDo } from "@/components/ui/WhatToDo";
import { SelectedMark, optionCardClass } from "@/components/ui/optionCard";
import { GENERIC_ERROR } from "@/lib/ui/copy";
import { CopyButton } from "./shared";
import type { PlanState } from "@/lib/access";
import { PlanPauseNotice, PlanUnknownNotice } from "@/components/ui/PlanPauseNotice";

// S6.1 Launch plan and copy kit, with the publication tracker on top and the bio updater at #bio.
// Every block the member edits is checked against the TEDx rules before it is saved; blocking flags refuse the save.

export interface LaunchProps {
  talkId: string; publication: PublicationState; publishedUrl: string | null; publishedAt: string | null; eventName: string; eventDate: string | null; year: number;
  organizerTimeline: string | null; windowStart: string | null; windowEnd: string | null;
  plan: PlanItem[]; kit: CopyKit; pack: UploadPack; displayName: string; hasMemberAccess: boolean; planState?: PlanState | null; ideaLocked: boolean; publishedTalks: number; todayIso: string;
}
type Msg = { code: string; message: string } | null;

export function Launch(p: LaunchProps) {
  const [msg, setMsg] = useState<Msg>(null);
  const [pending, start] = useTransition();
  const router = useRouter();
  const [pubSaved, setPubSaved] = useState(false);
  // The one question that is open: a redo that would replace the plan, or unsaved wording. It stays (busy) while the request runs.
  const [ask, setAsk] = useState<null | "std" | "ai" | "kit" | "pack" | "pub">(null);
  // Set when the content guidelines check could not run on generated copy; shown until the next action.
  const [notice, setNotice] = useState<string | null>(null);
  // A generation the TEDx rules check turned down comes back with its id. The next click for the same block sends
  // that id, so "try again" asks for new copy instead of getting the refused copy back. The server makes the id.
  const [refused, setRefused] = useState<Record<string, string>>({});
  const run = (fn: () => Promise<{ ok: boolean; code?: string; message?: string; detail?: unknown; data?: unknown }>, after?: () => void, block?: "pack" | "kit" | "bio") => {
    setMsg(null); setPubSaved(false); setNotice(null);
    start(async () => {
      const r = await fn();
      setAsk(null);
      if (!r.ok) {
        const id = (r.detail as { refused?: unknown } | undefined)?.refused;
        if (block && typeof id === "string") setRefused((x) => ({ ...x, [block]: id }));
        setMsg({ code: r.code ?? "ERROR", message: r.message ?? GENERIC_ERROR });
        // Part of a save may have gone through (the publication is saved even when the copy is not): show what is stored.
        if (r.code === "PARTIAL_SAVE") router.refresh();
        return;
      }
      if (block) setRefused((x) => { const { [block]: _done, ...rest } = x; return rest; });
      const n = (r.data as { notice?: unknown } | undefined)?.notice;
      if (typeof n === "string") setNotice(n);
      after?.(); router.refresh();
    });
  };
  const gate = msg ? gateFor(msg.code, msg.message, "Launch tools") : null;

  // --- Publication tracker ---
  const [state, setState] = useState<PublicationState>(p.publication);
  const [url, setUrl] = useState(p.publishedUrl ?? "");
  const [timeline, setTimeline] = useState(p.organizerTimeline ?? "");
  const [ws, setWs] = useState(p.windowStart ?? ""); const [we, setWe] = useState(p.windowEnd ?? "");
  const [eventName, setEventName] = useState(p.eventName === "the TEDx event" ? "" : p.eventName);
  // What the publication form held when it was last saved (or opened). Anything different is an unsaved edit: it
  // shows a note by the button and is part of the leave-page warning below (Codex audit, finding 31).
  const pubForm = { state, url, timeline, ws, we, eventName };
  const [pubBase, setPubBase] = useState(() => fingerprint(pubForm));
  const pubDirty = fingerprint(pubForm) !== pubBase;
  const savePublication = () => {
    const sent = pubForm;
    setAsk(null);
    run(async () => {
      const r = await setPublication(p.talkId, { state: sent.state, url: sent.url || null, organizerTimeline: sent.timeline || null, windowStart: sent.ws || null, windowEnd: sent.we || null, eventName: sent.eventName || null });
      // A partial save has stored the publication itself; only the plan or the copy was not updated.
      if (r.ok || r.code === "PARTIAL_SAVE") setPubBase(fingerprint(sent));
      return r;
    }, () => setPubSaved(true));
  };
  const stateCopy = PUBLICATION.find((s) => s.key === state)!;
  const published = p.publication === "published";

  // --- Plan ---
  // Wording being edited, by item id. Only the wording is kept here: the ticks always come from the server (p.plan),
  // so saving the wording cannot undo an item ticked while editing (ASTRA-35).
  const [planText, setPlanText] = useState<Record<string, string>>({});
  const [editingPlan, setEditingPlan] = useState(false);
  const planEdits = p.plan.flatMap((item) => (item.id && planText[item.id] !== undefined && planText[item.id] !== item.text ? [{ id: item.id, text: planText[item.id] }] : []));
  const progress = planProgress(p.plan);
  const due = dueNow(p.plan, p.todayIso);
  const relative = p.plan.some((i) => isRelative(i.when));
  const [launchDate, setLaunchDate] = useState(nextMondayOrTuesday(new Date(p.todayIso + "T00:00:00Z")));
  const byPhase = useMemo(() => { const m = new Map<string, { item: PlanItem; index: number }[]>(); p.plan.forEach((item, index) => { const k = item.phase; if (!m.has(k)) m.set(k, []); m.get(k)!.push({ item, index }); }); return m; }, [p.plan]);

  // --- Copy kit ---
  // A generated kit shows as soon as the server has it. Unsaved edits are kept when only the bio lines changed.
  // The fields stay editable while a save runs. So the "unsaved" flag is cleared after a save only if the text is
  // still what was sent, and text typed during the save is not replaced when the saved copy comes back from the
  // server (finding 31). A regeneration the member confirmed does replace it: `discard` says so before the new copy
  // arrives, whichever of the two (the result, the refreshed page) gets here first.
  const [kitDirty, setKitDirty] = useState(false);
  const [kit, setKit] = useState<CopyKit>(p.kit);
  const [kitSeen, setKitSeen] = useState(() => fingerprint(p.kit));
  const kitNow = useRef(kit); kitNow.current = kit;
  const kitDiscard = useRef(false);
  // A39 A2-M19: when the official link changed, the edits get the new link in place of the old one as well, so the
  // screen never shows the outdated link and saving does not bring it back.
  const officialLink = p.publication === "published" ? p.publishedUrl : null;
  if (fingerprint(p.kit) !== kitSeen) {
    setKitSeen(fingerprint(p.kit));
    if (kitDirty && !kitDiscard.current) {
      const edited = { ...kit, bio_updates: p.kit.bio_updates };
      setKit(officialLink && hasKitCopy(edited) && edited.applied_url !== officialLink ? insertLink(edited, officialLink, edited.applied_url ?? null) : edited);
    } else setKit(p.kit);
  }
  const kitFlags = useMemo(() => complianceFlags(kitText(kit), { requirePhrase: true }), [kit]);
  const saveKit = () => { const sent = kit; run(() => saveCopyKit(p.talkId, sent), () => setKitDirty(fingerprint(kitNow.current) !== fingerprint(sent))); };
  const draftKit = () => {
    kitDiscard.current = true;
    run(async () => { const r = await generateCopyKit(p.talkId, refused.kit); if (!r.ok) kitDiscard.current = false; return r; }, () => { setKitDirty(false); kitDiscard.current = false; }, "kit");
  };
  const regenerateKit = () => { if (kitDirty) setAsk("kit"); else draftKit(); };

  // --- Upload pack ---
  // Follows the server the same way: a pack with unsaved edits is not replaced by the copy a save sends back.
  const [packDirty, setPackDirty] = useState(false);
  const [pack, setPack] = useState<UploadPack>(p.pack);
  const [packSeen, setPackSeen] = useState(() => fingerprint(p.pack));
  const packNow = useRef(pack); packNow.current = pack;
  const packDiscard = useRef(false);
  // A39 A2-L3: the tags field keeps the text as it is typed (a comma at the end stays); the list is read from it on every
  // change for the checks and the save, and the field is rewritten from the list only on blur or when the server's pack arrives.
  const [tagsRaw, setTagsRaw] = useState((p.pack.tags ?? []).join(", "));
  if (fingerprint(p.pack) !== packSeen) { setPackSeen(fingerprint(p.pack)); if (!packDirty || packDiscard.current) { setPack(p.pack); setTagsRaw((p.pack.tags ?? []).join(", ")); } }
  const packChecks = useMemo(() => uploadPackChecks(pack, p.displayName, eventName || p.eventName), [pack, p.displayName, eventName, p.eventName]);
  const packBlocked = useMemo(() => packBlock(pack), [pack]);
  const savePack = () => { const sent = { ...pack, tags: parseTags(tagsRaw) }; setTagsRaw(sent.tags.join(", ")); run(() => saveUploadPack(p.talkId, sent), () => setPackDirty(fingerprint(packNow.current) !== fingerprint(sent))); };
  const draftPack = () => {
    packDiscard.current = true;
    run(async () => { const r = await generateUploadPack(p.talkId, refused.pack); if (!r.ok) packDiscard.current = false; return r; }, () => { setPackDirty(false); packDiscard.current = false; }, "pack");
  };
  const regeneratePack = () => { if (packDirty) setAsk("pack"); else draftPack(); };
  const WORDING_REPLACE = "This writes new wording in place of what you have now, including the edits you have not saved. It cannot be undone. Replace it?";
  const planDirty = editingPlan && planEdits.length > 0;
  useUnsavedWarning(planDirty || kitDirty || packDirty || pubDirty);

  // --- Bio updater ---
  const [bioIn, setBioIn] = useState({ linkedin_about: "", website_bio: "", signature_line: "" });
  const [bioOut, setBioOut] = useState(p.kit.bio_updates ?? null);
  // A39 A2-M22: the free plan has one bio rewrite. It is used when a rewrite is stored (page) or was given in this
  // session, or when the server has said so. The bio already written stays on screen to read and copy.
  const [bioLimit, setBioLimit] = useState(false);
  // A null plan state means the plan could not be read: neither free nor paused is known, so the button waits for a reload.
  const planUnknown = !p.hasMemberAccess && p.planState === null;
  const freeBio = !p.hasMemberAccess && !planUnknown && !p.planState?.paid;
  const bioUsed = freeBio && (bioLimit || !!(bioOut && (bioOut.linkedin_about || bioOut.website_bio || bioOut.signature_line)));

  const ta = "w-full rounded-[var(--radius)] border border-[var(--input)] bg-[var(--surface)] p-2 t-body";
  const input = "h-11 rounded-[var(--radius)] border border-[var(--input)] bg-[var(--surface)] px-2 t-body";

  return (
    <div className="flex flex-col gap-4" aria-busy={pending || undefined}>
      <div className="flex flex-col gap-2">
        <h1 className="t-page-title">Launch plan</h1>
        <p className="t-compact text-[var(--text-secondary)]">Share your talk the right way. The rules below keep you inside what TEDx allows.</p>
        <WhatToDo steps={["Tell us where your talk stands.", "Start the launch plan.", "Use the ready wording to share your talk."]} />
        <div className="t-compact">
          <p className="font-medium">Sharing rules</p>
          <ul className="list-disc pl-5 text-[var(--text-secondary)]">
            <li>Share the official link only.</li>
            <li>Do not upload the video yourself.</li>
            <li>Do not use the TEDx logo.</li>
            <li>Always say: an independently organized TEDx event.</li>
          </ul>
        </div>
      </div>
      {gate ? <Gate {...gate} onNotNow={() => setMsg(null)} /> : msg && <ErrorNote>{msg.message}</ErrorNote>}
      {notice && <p role="status" className="rounded-[var(--radius)] border border-[var(--warning-text)] p-3 t-compact">{notice}</p>}

      {/* F4.1 Publication tracker */}
      <Card className="flex flex-col gap-3">
        <h2 className="t-section">Step 1: Where your talk stands</h2>
        <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Publication state">
          {(() => {
            const opts = PUBLICATION.map((item) => ({ value: item.key }));
            return PUBLICATION.map((s) => (
              <button
                key={s.key}
                type="button"
                role="radio"
                aria-checked={state === s.key}
                tabIndex={radioTabIndex(opts, state, s.key)}
                onClick={() => setState(s.key)}
                onKeyDown={(e) => onRadioGroupKeyDown(e, opts, state, setState)}
                className={optionCardClass(state === s.key, "t-compact")}
              ><SelectedMark selected={state === s.key} />{s.label}</button>
            ));
          })()}
        </div>
        <p className="t-compact text-[var(--text-secondary)]">{stateCopy.copy}</p>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <label className="flex flex-col t-metadata">Event name<input value={eventName} onChange={(e) => setEventName(e.target.value)} placeholder="TEDxYourCity" className={input} /></label>
          <label className="flex flex-col t-metadata">What the organizer said about timing<input value={timeline} onChange={(e) => setTimeline(e.target.value)} placeholder="e.g. four to six weeks after the event" className={input} /></label>
          <label className="flex flex-col t-metadata">Expected upload window, from<input type="date" value={ws} onChange={(e) => setWs(e.target.value)} className={input} /></label>
          <label className="flex flex-col t-metadata">to<input type="date" value={we} onChange={(e) => setWe(e.target.value)} className={input} /></label>
          <label className="flex flex-col t-metadata sm:col-span-2">Official link (YouTube or TED){state === "published" && <span className="text-[var(--warning-text)]"> required</span>}<input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://www.youtube.com/watch?v=..." className={cx(input, url && !isOfficialUrl(url) && "border-[var(--warning-text)]")} inputMode="url" /></label>
        </div>
        {url && !isOfficialUrl(url) && <p className="t-metadata text-[var(--warning-text)]">Only the official upload counts: a youtube.com, youtu.be or ted.com link.</p>}
        <div className="flex flex-wrap items-center gap-2">
          <Button loading={pending} disabled={state === "published" && !isOfficialUrl(url)} onClick={() => { if (p.publication === "published" && state !== "published") setAsk("pub"); else savePublication(); }}>Save publication</Button>
          {pubDirty && <span role="status" className="t-metadata text-[var(--warning-text)]">Unsaved changes.</span>}
          {pubSaved && !pubDirty && <span role="status" className="t-compact text-[var(--success-text)]">Publication details saved.</span>}
          {p.publishedAt && <span className="t-metadata text-[var(--text-muted)]">Link logged {new Date(p.publishedAt).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" })}. The plan and the copy kit carry it.</span>}
        </div>
        {ask === "pub" && <InlineConfirm question={`Move your talk back from Published to ${publicationLabel(state)}? This clears the date the link was logged, and the link is no longer used as your official video. Your launch plan and copy stay as they are.`} yes="Yes, move it back" no="No, keep it published" busy={pending} onYes={savePublication} onNo={() => setAsk(null)} />}
      </Card>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {/* F4.3 Launch plan */}
        <Card className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="t-section">Step 2: Your launch plan {p.plan.length > 0 && <span className="t-metadata text-[var(--text-muted)]">{progress.done} of {progress.total} done</span>}</h2>
            <div className="flex flex-wrap items-start gap-3">
              <div className="flex flex-col items-start gap-1">
                <Button size="sm" variant={p.plan.length ? "ghost" : "secondary"} loading={pending} onClick={() => { if (p.plan.length) setAsk("std"); else run(() => useStandardPlan(p.talkId)); }}>Use the standard plan</Button>
                <AiActionNote>A ready-made plan. Ready at once.</AiActionNote>
              </div>
              <div className="flex flex-col items-start gap-1">
                <Button size="sm" variant={p.plan.length ? "ghost" : "milestone"} loading={pending} disabled={!p.ideaLocked} onClick={() => { if (p.plan.length) setAsk("ai"); else run(() => generatePlan(p.talkId)); }}>Draft my plan with our system</Button>
                <AiActionNote>Takes about a minute.</AiActionNote>
              </div>
            </div>
          </div>
          {(ask === "std" || ask === "ai") && <InlineConfirm question="This replaces your current plan and clears its ticks. Replace it?" yes="Yes, replace it" no="No, keep mine" busy={pending} onYes={() => run(() => (ask === "std" ? useStandardPlan(p.talkId) : generatePlan(p.talkId)))} onNo={() => setAsk(null)} />}
          {p.plan.length === 0 && <p className="t-compact text-[var(--text-secondary)]">{published ? "Your talk is published; the first two weeks matter most. Start with the standard plan." : "Log your event date and expected upload window above, then start the plan. Dates stay relative until the official link arrives."}</p>}
          {p.plan.length > 0 && (
            <>
              <div className="h-2 w-full rounded-full bg-[var(--surface-2)]" role="progressbar" aria-valuenow={progress.percent} aria-valuemin={0} aria-valuemax={100} aria-label="Launch plan progress"><div className="h-2 rounded-full bg-[var(--accent-solid)]" style={{ width: `${progress.percent}%` }} /></div>
              {due.length > 0 && <p className="t-compact text-[var(--accent-text)]">{due.length} item{due.length === 1 ? "" : "s"} due now.</p>}
              {relative && (
                <form className="flex flex-wrap items-end gap-2 t-compact" onSubmit={(e) => { e.preventDefault(); run(() => datePlanFromLaunch(p.talkId, launchDate)); }}>
                  <label className="flex flex-col t-metadata">Launch day (a Monday or Tuesday on or after the link)<input type="date" value={launchDate} onChange={(e) => setLaunchDate(e.target.value)} className={input} /></label>
                  <Button size="sm" type="submit" variant="secondary" loading={pending} disabled={!published}>Date the plan</Button>
                  {!published && <span className="t-metadata text-[var(--text-muted)]">Dates are set only once the official link is logged.</span>}
                </form>
              )}
              {Array.from(byPhase.entries()).map(([phase, rows]) => (
                <section key={phase} aria-label={PHASE_LABEL[phase as keyof typeof PHASE_LABEL]}>
                  <h3 className="t-label text-[var(--text-muted)]">{PHASE_LABEL[phase as keyof typeof PHASE_LABEL] ?? phase}</h3>
                  <ul className="flex flex-col gap-1">
                    {rows.map(({ item, index }) => (
                      <li key={item.id ?? index} className={cx("flex items-start gap-2 py-1", item.done && "text-[var(--text-secondary)]")}>
                        <input type="checkbox" className="mt-0.5 h-6 w-6 shrink-0" checked={!!item.done} onChange={(e) => run(() => setItemDoneById(p.talkId, item.id ?? "", e.target.checked))} aria-label={`Done: ${item.text}`} />
                        <div className="min-w-0">
                          <span className={cx("t-metadata tabular", !item.done && isDatedWhen(item.when) && item.when.trim() <= p.todayIso ? "text-[var(--accent-text)]" : "text-[var(--text-muted)]")}>{whenLabel(item.when)}</span>
                          {editingPlan && item.id ? <textarea value={planText[item.id] ?? item.text} onChange={(e) => setPlanText((t) => ({ ...t, [item.id!]: e.target.value }))} rows={2} maxLength={500} className={ta} aria-label="Plan item" /> : <p className={cx("t-compact", item.done && "line-through")}>{item.text}</p>}
                        </div>
                      </li>
                    ))}
                  </ul>
                </section>
              ))}
              <div className="flex flex-wrap gap-2">
                {!editingPlan ? <Button size="sm" variant="ghost" onClick={() => { setPlanText({}); setEditingPlan(true); }}>Edit the wording</Button> : <><Button size="sm" loading={pending} onClick={() => { if (!planEdits.length) { setEditingPlan(false); return; } run(() => savePlanText(p.talkId, planEdits), () => { setEditingPlan(false); setPlanText({}); }); }}>Save plan</Button><Button size="sm" variant="ghost" onClick={() => { setEditingPlan(false); setPlanText({}); }}>Cancel</Button></>}
              </div>
            </>
          )}
        </Card>

        {/* F4.4 Copy kit */}
        <Card className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="t-section">Step 3: Wording to share (copy kit)</h2>
            <div className="flex flex-wrap items-start gap-2">
              <div className="flex flex-col items-start gap-1">
                <Button size="sm" variant={hasKitCopy(p.kit) ? "ghost" : "milestone"} loading={pending} disabled={!p.ideaLocked} onClick={regenerateKit}>{hasKitCopy(p.kit) ? "Draft again" : "Draft my wording with our system"}</Button>
                <AiActionNote>Takes about a minute.</AiActionNote>
              </div>
              {kitDirty && <Button size="sm" loading={pending} disabled={kitFlags.some((f) => f.blocking)} onClick={saveKit}>Save edits</Button>}
              {hasKitCopy(kit) && <CopyButton text={kitText(kit)} label="Copy all" />}
            </div>
          </div>
          {ask === "kit" && <InlineConfirm question={WORDING_REPLACE} yes="Yes, replace it" no="No, keep mine" busy={pending} onYes={draftKit} onNo={() => setAsk(null)} />}
          {!p.ideaLocked && <p className="t-compact text-[var(--text-secondary)]">The kit is written from your locked idea. <Link href="/find/idea-lab" className="underline">Lock an idea</Link> first.</p>}
          {kitFlags.length > 0 && (
            <ul role="alert" className="flex flex-col gap-1 rounded-[var(--radius)] border border-[var(--warning-text)] p-2 t-compact">
              {kitFlags.map((f, i) => <li key={i}><strong>{f.rule}</strong>{f.quote ? <>: "{f.quote}"</> : null}. {f.fix}{f.blocking ? " (fix before saving)" : ""}</li>)}
            </ul>
          )}
          {KIT_BLOCKS.map((b) => {
            const v = kit[b.key]; if (v === undefined) return null;
            const text = Array.isArray(v) ? v.join("\n") : typeof v === "string" ? v : "";
            return (
              <div key={b.key} className="flex flex-col gap-1">
                <div className="flex flex-wrap items-center justify-between gap-2"><span className="t-compact font-medium">{b.label}</span><span className="flex items-center gap-2"><span className="t-metadata text-[var(--text-muted)]">{b.hint}</span><CopyButton text={text} /></span></div>
                <textarea value={text} rows={Array.isArray(v) ? Math.min(12, v.length + 1) : Math.min(10, Math.max(2, Math.ceil(text.length / 90)))} onChange={(e) => { setKit((k) => ({ ...k, [b.key]: Array.isArray(v) ? e.target.value.split("\n") : e.target.value })); setKitDirty(true); }} className={ta} aria-label={b.label} />
              </div>
            );
          })}
          {!hasKitCopy(kit) && p.ideaLocked && <p className="t-compact text-[var(--text-secondary)]">Email, LinkedIn post, newsletter block, signature line, ten angles, three outreach notes and a bio line, each with the right phrasing and the official link once it exists.</p>}
        </Card>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {/* F4.2 Upload pack */}
        <Card className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="t-section">Step 4: Pack for the organizer</h2>
            <div className="flex flex-wrap items-start gap-2">
              <div className="flex flex-col items-start gap-1">
                <Button size="sm" variant={pack.titles?.length ? "ghost" : "milestone"} loading={pending} disabled={!p.ideaLocked} onClick={regeneratePack}>{pack.titles?.length ? "Draft again" : "Draft my pack with our system"}</Button>
                <AiActionNote>Takes about a minute.</AiActionNote>
              </div>
              {packDirty && <Button size="sm" loading={pending} disabled={!!packBlocked} onClick={savePack}>Save edits</Button>}
              {pack.titles?.length ? <CopyButton text={uploadPackText(pack)} label="Copy all" /> : null}
            </div>
          </div>
          {ask === "pack" && <InlineConfirm question={WORDING_REPLACE} yes="Yes, replace it" no="No, keep mine" busy={pending} onYes={draftPack} onNo={() => setAsk(null)} />}
          <p className="t-compact text-[var(--text-secondary)]">Organizers set the title, description and tags at upload. Send them yours before the event so the talk is named for its idea, not by someone in a hurry.</p>
          {pack.titles?.length ? (
            <>
              {packBlocked && !packBlocked.tag && <p role="alert" className="rounded-[var(--radius)] border border-[var(--warning-text)] p-2 t-compact">{packBlockMessage(packBlocked)} Fix it before saving.</p>}
              {packChecks.length > 0 && <ul className="t-metadata text-[var(--warning-text)]">{packChecks.map((c, i) => <li key={i}>{c}</li>)}</ul>}
              <label className="flex flex-col gap-1 t-compact">Three title options (one per line, 100 characters each at most)<textarea value={(pack.titles ?? []).join("\n")} rows={3} onChange={(e) => { setPack((x) => ({ ...x, titles: e.target.value.split("\n") })); setPackDirty(true); }} className={ta} /></label>
              <label className="flex flex-col gap-1 t-compact">Description (2 to 3 sentences with a hook)<textarea value={pack.description ?? ""} rows={3} onChange={(e) => { setPack((x) => ({ ...x, description: e.target.value })); setPackDirty(true); }} className={ta} /></label>
              <label className="flex flex-col gap-1 t-compact">Bio (4 to 7 sentences)<textarea value={pack.bio ?? ""} rows={5} onChange={(e) => { setPack((x) => ({ ...x, bio: e.target.value })); setPackDirty(true); }} className={ta} /></label>
              <label className="flex flex-col gap-1 t-compact">Five tags (comma separated)<input value={tagsRaw} onChange={(e) => { setTagsRaw(e.target.value); setPack((x) => ({ ...x, tags: parseTags(e.target.value) })); setPackDirty(true); }} onBlur={() => setTagsRaw((pack.tags ?? []).join(", "))} aria-invalid={packBlocked?.tag ? true : undefined} className={input} /></label>
              {packBlocked?.tag && <p role="alert" className="t-metadata text-[var(--warning-text)]">{packBlockMessage(packBlocked)} Change this tag before saving.</p>}
            </>
          ) : null}
        </Card>

        {/* F4.11 Bio updater */}
        <Card id="bio" className="flex flex-col gap-3 scroll-mt-20">
          <h2 className="t-section">Step 5: Update your bio</h2>
          <p className="t-compact text-[var(--text-secondary)]">Paste what you have now; you get it back with the talk added in the exact phrasing. The line itself: <em>{bioLine(eventName || p.eventName, p.year)}</em> <CopyButton compact text={bioLine(eventName || p.eventName, p.year)} /></p>
          <label className="flex flex-col gap-1 t-compact">LinkedIn About (current)<textarea value={bioIn.linkedin_about} rows={4} onChange={(e) => setBioIn((b) => ({ ...b, linkedin_about: e.target.value }))} className={ta} /></label>
          <label className="flex flex-col gap-1 t-compact">Website bio (current)<textarea value={bioIn.website_bio} rows={3} onChange={(e) => setBioIn((b) => ({ ...b, website_bio: e.target.value }))} className={ta} /></label>
          <label className="flex flex-col gap-1 t-compact">Email signature line (current)<input value={bioIn.signature_line} onChange={(e) => setBioIn((b) => ({ ...b, signature_line: e.target.value }))} className={input} /></label>
          <div className="flex flex-col items-start gap-1"><Button size="sm" variant="secondary" loading={pending} disabled={planUnknown || p.planState?.paused || bioUsed || (!bioIn.linkedin_about && !bioIn.website_bio && !bioIn.signature_line)} onClick={() => run(async () => { const r = await updateBio(p.talkId, bioIn, refused.bio); if (r.ok && r.data) setBioOut({ linkedin_about: r.data.linkedin_about, website_bio: r.data.website_bio, signature_line: r.data.signature_line }); if (!r.ok && r.code === "SPARK_BIO_LIMIT") setBioLimit(true); return r; }, undefined, "bio")}>Rewrite my bio with our system{freeBio ? " (free plan: one use)" : ""}</Button>{planUnknown ? <PlanUnknownNotice /> : p.planState?.paused ? <PlanPauseNotice until={p.planState.pausedUntil} /> : bioUsed ? <p role="status" className="t-compact text-[var(--text-secondary)]">You have used the one free bio rewrite. Your bio is below and you can still copy it. Members can rewrite as often as they need.</p> : <AiActionNote>Takes about a minute.</AiActionNote>}</div>
          {bioOut && (["linkedin_about", "website_bio", "signature_line"] as const).map((k) => (
            <div key={k} className="flex flex-col gap-1">
              <div className="flex items-center justify-between"><span className="t-compact font-medium">{k === "linkedin_about" ? "LinkedIn About" : k === "website_bio" ? "Website bio" : "Signature line"}</span><CopyButton text={bioOut[k] ?? ""} /></div>
              <p className="t-body whitespace-pre-wrap rounded-[var(--radius)] bg-[var(--surface-2)] p-2">{bioOut[k]}</p>
            </div>
          ))}
        </Card>
      </div>

      {/* F4.12 Second-talk guard */}
      {p.publishedTalks > 0 && (
        <Card className="flex flex-col gap-2">
          <h2 className="t-section">{SECOND_TALK_GUARD.title}</h2>
          <p className="t-body text-[var(--text-secondary)]">{SECOND_TALK_GUARD.body}</p>
          <div><Link href="/find/idea-lab" className="inline-flex min-h-11 items-center rounded-[var(--radius)] border border-[var(--border)] px-4 t-compact">{SECOND_TALK_GUARD.cta}</Link></div>
        </Card>
      )}
      <p className="t-metadata text-[var(--text-muted)]">Nothing here edits video; you cut any clip with your own tools, 60 seconds at most, tagged to the event's TEDx account.</p>
      <StepFooter back={{ href: "/deliver/timer", label: "Practice timer" }} next={{ href: "/today", label: "Back to Today", verbatim: true }} lead="This is the last step." />
    </div>
  );
}
