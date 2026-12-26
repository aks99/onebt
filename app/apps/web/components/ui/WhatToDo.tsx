"use client";
import { GuidedHint } from "./GuidedHint";

// "What to do here": two to four numbered steps under a screen's title. Open in Guided mode, behind "Show guide" in Expert.
export function WhatToDo({ steps, note }: { steps: string[]; note?: string }) {
  return (
    <GuidedHint title="What to do here">
      <ol data-what-to-do className="flex list-decimal flex-col gap-1 pl-5">
        {steps.map((s) => <li key={s}>{s}</li>)}
      </ol>
      {note && <p className="mt-2">{note}</p>}
    </GuidedHint>
  );
}
