"use client";
import { useState } from "react";
import { SaveStatus } from "@/components/ui/SaveStatus";
import { SelectedMark, optionCardClass } from "@/components/ui/optionCard";
import { TextSizeProvider, useTextSize } from "@/components/ui/TextSize";
import { onRadioGroupKeyDown, radioTabIndex } from "@/lib/ui/radiogroup";
import { TEXT_SIZE_OPTIONS, type TextSize } from "@/lib/ui/textSize";

// Text size on My account. It changes the page at once and is kept on this device, with no request to the server.
// `compact` is the same choice in one short row for the login page and the onboarding header: no descriptions, and the
// saved note is read aloud only. The three buttons share the row, and the last one moves to a second row when the text is too big for 320px.
export function TextSizeControl({ compact = false }: { compact?: boolean }) {
  const { size, setSize } = useTextSize();
  const [saved, setSaved] = useState(false);
  const choose = (next: TextSize) => { if (next !== size) { setSize(next); setSaved(true); } };
  return (
    <div className={compact ? "flex flex-col gap-1" : "flex flex-col gap-2"}>
      <div role="radiogroup" aria-label="Text size" className={compact ? "flex flex-wrap gap-2" : "grid grid-cols-1 gap-2 sm:grid-cols-3"}>
        {TEXT_SIZE_OPTIONS.map((o) => {
          const selected = size === o.value;
          return (
            <button key={o.value} type="button" role="radio" aria-checked={selected} tabIndex={radioTabIndex(TEXT_SIZE_OPTIONS, size, o.value)}
              onClick={() => choose(o.value)} onKeyDown={(e) => onRadioGroupKeyDown(e, TEXT_SIZE_OPTIONS, size, choose)} className={optionCardClass(selected, compact ? "flex flex-1 items-center justify-center whitespace-nowrap px-2 py-1 text-center" : undefined)}>
              <span className={selected ? "t-body block font-[500]!" : "t-body block"}><SelectedMark selected={selected} />{o.label}</span>
              {!compact && <span className="t-compact font-normal text-[var(--text-secondary)]">{o.description}</span>}
            </button>
          );
        })}
      </div>
      {compact ? <span role="status" className="sr-only">{saved ? "Saved" : ""}</span> : <SaveStatus state={saved ? "saved" : "idle"} />}
    </div>
  );
}

// For the screens outside the member shell (login, onboarding), which have no provider of their own. `initial` is the
// cookie the server read. The choice is kept in the cookie and localStorage, so it works signed out.
export function CompactTextSize({ initial = "standard" }: { initial?: TextSize }) {
  return (
    <TextSizeProvider initial={initial}>
      <div className="flex flex-col gap-1">
        <span className="t-compact text-[var(--text-secondary)]" aria-hidden="true">Text size</span>
        <TextSizeControl compact />
      </div>
    </TextSizeProvider>
  );
}
