"use client";
import { useState } from "react";
import { SaveStatus } from "@/components/ui/SaveStatus";
import { SelectedMark, optionCardClass } from "@/components/ui/optionCard";
import { useTextSize } from "@/components/ui/TextSize";
import { onRadioGroupKeyDown, radioTabIndex } from "@/lib/ui/radiogroup";
import { TEXT_SIZE_OPTIONS, type TextSize } from "@/lib/ui/textSize";

// Text size on My account. It changes the page at once and is kept on this device, with no request to the server.
export function TextSizeControl() {
  const { size, setSize } = useTextSize();
  const [saved, setSaved] = useState(false);
  const choose = (next: TextSize) => { if (next !== size) { setSize(next); setSaved(true); } };
  return (
    <div className="flex flex-col gap-2">
      <div role="radiogroup" aria-label="Text size" className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        {TEXT_SIZE_OPTIONS.map((o) => {
          const selected = size === o.value;
          return (
            <button key={o.value} type="button" role="radio" aria-checked={selected} tabIndex={radioTabIndex(TEXT_SIZE_OPTIONS, size, o.value)}
              onClick={() => choose(o.value)} onKeyDown={(e) => onRadioGroupKeyDown(e, TEXT_SIZE_OPTIONS, size, choose)} className={optionCardClass(selected)}>
              <span className={selected ? "t-body block font-[500]!" : "t-body block"}><SelectedMark selected={selected} />{o.label}</span>
              <span className="t-compact font-normal text-[var(--text-secondary)]">{o.description}</span>
            </button>
          );
        })}
      </div>
      <SaveStatus state={saved ? "saved" : "idle"} />
    </div>
  );
}
