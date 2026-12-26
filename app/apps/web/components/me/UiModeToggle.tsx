"use client";
import { useState, useTransition } from "react";
import { SaveStatus } from "@/components/ui/SaveStatus";
import { ErrorNote } from "@/components/ui/ErrorNote";
import { SelectedMark, optionCardClass } from "@/components/ui/optionCard";
import { postAmplify } from "@/lib/phase2-client";

// Platform P8: Guided (step-by-step hints) or Expert (compact workspace).
type Mode = "guided" | "expert";
const OPTIONS: { key: Mode; label: string; copy: string }[] = [
  { key: "guided", label: "Guided", copy: "Full step-by-step hints on every screen." },
  { key: "expert", label: "Expert", copy: "A compact workspace with the hints tucked away." },
];
export function UiModeToggle({ talkId, initial }: { talkId: string | null; initial: Mode }) {
  const [mode, setMode] = useState<Mode>(initial); const [err, setErr] = useState<string | null>(null); const [saved, setSaved] = useState(false); const [pending, start] = useTransition();
  const choose = (m: Mode) => {
    if (m === mode || pending) return;
    const prev = mode; setMode(m); setErr(null); setSaved(false);
    start(async () => {
      const r = await postAmplify("ui_mode", talkId ?? "", { mode: m });
      if (!r.ok) { setMode(prev); setErr(r.message ?? "Could not save that. Try again."); } else setSaved(true);
    });
  };
  return (
    <div className="flex flex-col gap-2">
      <div role="radiogroup" aria-label="Workspace mode" className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {OPTIONS.map((o) => (
          <button key={o.key} role="radio" aria-checked={mode === o.key} disabled={pending} onClick={() => choose(o.key)}
            className={optionCardClass(mode === o.key)}>
            <span className={mode === o.key ? "t-body block font-[500]!" : "t-body block"}><SelectedMark selected={mode === o.key} />{o.label}</span><span className="t-compact font-normal text-[var(--text-secondary)]">{o.copy}</span>
          </button>
        ))}
      </div>
      {err && <ErrorNote>{err}</ErrorNote>}
      <SaveStatus state={err ? "idle" : pending ? "saving" : saved ? "saved" : "idle"} />
    </div>
  );
}
