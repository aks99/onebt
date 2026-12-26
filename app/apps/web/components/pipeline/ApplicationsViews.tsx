"use client";
import { useEffect, useState } from "react";
import { cx } from "@onebigtalk/ui";
import { Board, type BoardCard } from "./Board";
import { ApplicationsList } from "./ApplicationsList";
import { useUiMode } from "@/components/ui/GuidedHint";
import { onRadioGroupKeyDown, radioTabIndex } from "@/lib/ui/radiogroup";

type View = "list" | "board";
const KEY = "obt_apps_view";
const OPTIONS: { value: View; label: string }[] = [{ value: "list", label: "List" }, { value: "board", label: "Board" }];

// List in Guided mode, Board in Expert, unless the member chose. The choice is read after mount so the server and the
// first client render agree.
export function ApplicationsViews({ cards }: { cards: BoardCard[] }) {
  const mode = useUiMode();
  const [chosen, setChosen] = useState<View | null>(null);
  useEffect(() => { try { const v = window.localStorage.getItem(KEY); if (v === "list" || v === "board") setChosen(v); } catch { /* storage blocked: keep the default */ } }, []);
  const view: View = chosen ?? (mode === "expert" ? "board" : "list");
  const pick = (v: View) => { setChosen(v); try { window.localStorage.setItem(KEY, v); } catch { /* the choice still holds for this visit */ } };
  return (
    <div className="flex flex-col gap-3">
      <div role="radiogroup" aria-label="How to show your applications" className="flex items-center gap-2 t-compact">
        <span className="text-[var(--text-secondary)]">Show as</span>
        {OPTIONS.map((o) => (
          <button key={o.value} type="button" role="radio" aria-checked={view === o.value} tabIndex={radioTabIndex(OPTIONS, view, o.value)} onClick={() => pick(o.value)} onKeyDown={(e) => onRadioGroupKeyDown(e, OPTIONS, view, pick)}
            className={cx("min-h-11 rounded-[var(--radius)] border px-4 t-compact", view === o.value ? "border-[var(--text)] bg-[var(--surface-2)] font-medium shadow-[inset_0_0_0_1px_var(--text)]" : "border-[var(--border-subtle)]")}>{view === o.value ? "✓ " : ""}{o.label}</button>
        ))}
      </div>
      {view === "list" ? <ApplicationsList cards={cards} /> : <Board cards={cards} />}
    </div>
  );
}
