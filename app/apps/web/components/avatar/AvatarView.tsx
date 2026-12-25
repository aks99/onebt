"use client";
import { useId, useRef, useState } from "react";
import Link from "next/link";
import { Button } from "@onebigtalk/ui";
import { AiActionNote } from "@/components/ui/AiActionNote";
import { ErrorNote } from "@/components/ui/ErrorNote";
import { InlineConfirm } from "@/components/ui/InlineConfirm";
import { SaveStatus, type SaveState } from "@/components/ui/SaveStatus";
import { StepFooter } from "@/components/ui/StepFooter";
import { useBlurSave } from "@/components/ui/useBlurSave";
import { useServerState } from "@/components/ui/useServerState";
import { useUnsavedWarning } from "@/components/ui/useUnsavedWarning";
import { CopyButton, MsgBanner, Notice, type Msg } from "@/components/amplify/shared";
import { DraftDisclosure } from "@/components/workspace/DraftDisclosure";
import { FieldTools } from "@/components/workspace/FieldTools";
import { ProvenancePill } from "@/components/workspace/ProvenancePill";
import { YourTurn } from "@/components/workspace/YourTurn";
import { generateAvatar, resetAvatar, saveAvatarNotes } from "@/app/(app)/find/avatar/actions";
import { aiNote, GENERIC_ERROR } from "@/lib/ui/copy";
import type { AvatarProfile } from "@/lib/workspace/avatar";
import type { FieldSource } from "@/lib/workspace/types";

export const AVATAR_STANDING_LINE = "This is general guidance about volunteer curators. It is not about one named organizer, and nothing here promises acceptance.";
const NOTES_MAX = 4000;
const list = "list-disc space-y-1 pl-5 [overflow-wrap:anywhere]";

export function AvatarView({ talkId, profile, notes, hasLockedIdea, stale, edited }: {
  talkId: string; profile: AvatarProfile | null; notes: string; hasLockedIdea: boolean; stale: boolean; edited: boolean;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-5">
      <h1 className="t-page-title">Organizer and audience</h1>
      {profile ? <Saved talkId={talkId} profile={profile} notes={notes} stale={stale} edited={edited} /> : <Empty talkId={talkId} hasLockedIdea={hasLockedIdea} />}
      <p className="t-compact text-[var(--text-secondary)]">{AVATAR_STANDING_LINE}</p>
      <StepFooter back={{ href: "/find/events", label: "Event Finder" }} next={{ href: "/find/pitch", label: "Pitch Pack" }} />
    </div>
  );
}

// One request at a time, whatever is pressed. A result says what happened in words, never by colour alone.
function useGenerate(talkId: string) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Msg>(null);
  const [done, setDone] = useState<string | null>(null);
  const lock = useRef(false);
  async function run() {
    if (lock.current) return;
    lock.current = true; setBusy(true); setMsg(null); setDone(null);
    let r: Awaited<ReturnType<typeof generateAvatar>>;
    try { r = await generateAvatar(talkId); } catch { r = { ok: false, code: "TRY_AGAIN", message: GENERIC_ERROR }; }
    lock.current = false; setBusy(false);
    if (!r.ok) setMsg({ code: r.code, message: r.message });
    else setDone(r.data?.notice ?? "Your organizer profile is written.");
  }
  return { busy, msg, done, run, clear: () => setMsg(null) };
}

function Empty({ talkId, hasLockedIdea }: { talkId: string; hasLockedIdea: boolean }) {
  const g = useGenerate(talkId);
  return (
    <section aria-label="Organizer profile" className="flex flex-col gap-3">
      <p className="t-lede">Our system writes a plain picture of what curators look for and who sits in the room, from your locked idea and what you have saved.</p>
      <p className="t-body">You get four short blocks and three lines to carry into your pitch. Then you add your own notes.</p>
      {hasLockedIdea ? (
        <div className="flex flex-col items-start gap-2">
          <Button size="lg" loading={g.busy} onClick={g.run}>Write my organizer profile</Button>
          <AiActionNote>{aiNote()}</AiActionNote>
        </div>
      ) : (
        <p className="t-body">Lock one idea first. <Link href="/find/idea-lab" className="underline underline-offset-2">Open the Idea Lab</Link></p>
      )}
      <MsgBanner msg={g.msg} what="Writing your organizer profile" onClear={g.clear} />
      <Notice text={g.done} />
    </section>
  );
}

function Saved({ talkId, profile, notes, stale, edited }: { talkId: string; profile: AvatarProfile; notes: string; stale: boolean; edited: boolean }) {
  const g = useGenerate(talkId);
  const [asking, setAsking] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [resetMsg, setResetMsg] = useState<string | null>(null);
  async function put() {
    setResetting(true); setResetMsg(null);
    let ok = false, message = GENERIC_ERROR;
    try { const r = await resetAvatar(talkId); ok = r.ok; if (!r.ok) message = r.message; } catch { /* generic */ }
    setResetting(false);
    if (!ok) setResetMsg(message);
  }
  const { organizer: o, audience: a } = profile;
  // At the top when the idea changed, else at the foot: new stories or a new promise are a reason to write it again too.
  const again = asking ? (
    <InlineConfirm question="Write it again from your current idea? Your notes are kept." yes="Yes, write it again" no="Keep what I have" busy={g.busy}
      onYes={() => { setAsking(false); void g.run(); }} onNo={() => setAsking(false)} />
  ) : (
    <div className="flex flex-col items-start gap-2">
      <Button size="lg" variant="secondary" loading={g.busy} onClick={() => setAsking(true)}>Write it again</Button>
      <AiActionNote>{aiNote({ keeps: "Your notes are kept." })}</AiActionNote>
    </div>
  );
  return (
    <div className="flex min-w-0 flex-col gap-4">
      {stale && (
        <section aria-label="Your idea changed" className="flex flex-col gap-2 rounded-[var(--radius)] border border-[var(--border-strong)] bg-[var(--surface-2)] p-3">
          <p role="status" className="t-body">You changed your locked idea after this was written. It may no longer fit.</p>
          {again}
        </section>
      )}
      <MsgBanner msg={g.msg} what="Writing your organizer profile" onClear={g.clear} />
      <Notice text={g.done} />

      <div className="flex flex-col gap-3">
        <Block title="What curators look for" summary={`${o.looks_for.length} things`} open>
          {o.looks_for.length ? <ul className={list}>{o.looks_for.map((x, i) => <li key={i}>{x}</li>)}</ul> : <p>Nothing was written here.</p>}
        </Block>
        <Block title="What makes them set an application aside" summary={`${o.rejects.length} things`}>
          {o.rejects.length ? <ul className={list}>{o.rejects.map((x, i) => <li key={i}>{x.reason}{x.tied_to && <span className="block text-[var(--text-secondary)]">Tied to: {x.tied_to}</span>}</li>)}</ul> : <p>Nothing was written here.</p>}
        </Block>
        <Block title="Common myths about your topic and how your talk answers them" summary={`${profile.myths.length} myths`}>
          {profile.myths.length ? <ul className="space-y-3 [overflow-wrap:anywhere]">{profile.myths.map((x, i) => <li key={i}><span className="font-[500]">{x.myth}</span>{x.how_the_talk_answers && <span className="block">{x.how_the_talk_answers}</span>}</li>)}</ul> : <p>Nothing was written here.</p>}
        </Block>
        <Block title="Who is in the room" summary={a.cares_about.length ? `${a.cares_about.length} things they care about` : "A short picture"}>
          {a.who && <p className="[overflow-wrap:anywhere]">{a.who}</p>}
          {a.cares_about.length > 0 && <ul className={`${list} mt-2`}>{a.cares_about.map((x, i) => <li key={i}>{x}</li>)}</ul>}
          {!a.who && !a.cares_about.length && <p>Nothing was written here.</p>}
        </Block>
        {edited && (
          <div className="flex flex-col items-start gap-1">
            <Button variant="secondary" size="lg" loading={resetting} onClick={put}>Put back our system&apos;s version</Button>
            {resetMsg && <ErrorNote>{resetMsg}</ErrorNote>}
          </div>
        )}
      </div>

      <Notes talkId={talkId} saved={notes} />

      {profile.pitch_angles.length > 0 && (
        <section aria-labelledby="av-angles" className="flex flex-col gap-2">
          <h2 id="av-angles" className="t-section">Three lines for your pitch</h2>
          <ul className="flex flex-col gap-2">
            {profile.pitch_angles.slice(0, 3).map((x, i) => (
              <li key={i} className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-[var(--radius)] border border-[var(--border)] p-3">
                <span className="min-w-0 flex-1 t-body [overflow-wrap:anywhere]">{x}</span>
                <CopyButton text={x} />
              </li>
            ))}
          </ul>
        </section>
      )}

      {profile.needs_from_speaker.length > 0 && (
        <section aria-labelledby="av-missing" className="flex flex-col gap-2">
          <h2 id="av-missing" className="t-section">What is missing</h2>
          <ul className={`${list} t-body`}>{profile.needs_from_speaker.map((x, i) => <li key={i}>{x}</li>)}</ul>
        </section>
      )}
      {!stale && again}
    </div>
  );
}

function Block({ title, summary, open = false, children }: { title: string; summary: string; open?: boolean; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <ProvenancePill source="system" />
      <DraftDisclosure title={title} summary={summary} defaultOpen={open}>{children}</DraftDisclosure>
    </div>
  );
}

// The member's notes: saved when they leave the box, or at once when a polish or an earlier version is applied.
function Notes({ talkId, saved }: { talkId: string; saved: string }) {
  const id = useId();
  const [dirty, setDirty] = useState(false);
  const [value, setValue] = useServerState(saved, null, { dirty });
  const [state, setState] = useState<SaveState>("idle");
  const [failure, setFailure] = useState<string | null>(null);
  const blur = useBlurSave();
  useUnsavedWarning(dirty);
  const latest = useRef({ value, source: "member" as FieldSource });
  latest.current.value = value;
  const flight = useRef(false), again = useRef(false);
  async function send(): Promise<void> {
    if (flight.current) { again.current = true; return; }
    flight.current = true;
    const text = latest.current.value, source = latest.current.source;
    setState("saving"); setFailure(null);
    let ok = false, message: string | null = null;
    try { const r = await saveAvatarNotes(talkId, text, source); ok = r.ok; if (!r.ok) message = r.message; } catch { /* generic */ }
    flight.current = false;
    if (!ok) { setState("error"); setFailure(message ?? "Your notes were not saved. Your text is still here. Try again."); again.current = false; return; }
    if (again.current || latest.current.value !== text) { again.current = false; await send(); return; }
    setDirty(false); setState("saved");
  }
  const edit = (v: string) => { latest.current.source = "member"; setValue(v); setDirty(true); setState("idle"); setFailure(null); };
  const apply = async (next: string, source: FieldSource) => { latest.current.source = source; latest.current.value = next; setValue(next); setDirty(true); await send(); };
  return (
    <YourTurn hint="What will you carry into your pitch?">
      <label htmlFor={`${id}-n`} className="t-label">Your notes on the organizer and audience</label>
      <textarea id={`${id}-n`} rows={6} value={value} maxLength={NOTES_MAX} onChange={(e) => edit(e.target.value)} onBlur={() => { if (dirty) blur.save(send); }}
        className="w-full min-w-0 rounded-[var(--radius)] border border-[var(--input)] p-3 t-editor-body" />
      <div className="flex flex-wrap items-center gap-x-3">
        <SaveStatus state={blur.saving && state !== "error" ? "saving" : state} />
        {dirty && state === "idle" && <span className="t-compact text-[var(--text-secondary)]">Not saved yet</span>}
        <span className="t-compact tabular text-[var(--text-secondary)]">{value.length} of {NOTES_MAX} characters</span>
      </div>
      {failure && <ErrorNote>{failure}</ErrorNote>}
      <FieldTools talkId={talkId} fieldKey="avatar.notes" label="your notes" value={value} onApply={apply} />
    </YourTurn>
  );
}
