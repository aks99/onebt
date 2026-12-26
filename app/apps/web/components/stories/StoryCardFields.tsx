"use client";
import { useId, useState } from "react";
import { Button } from "@onebigtalk/ui";
import { inputClass, taClass } from "@/components/amplify/shared";
import { STORY_LIMITS } from "@/lib/phase2b/limits";
import { PLACEMENTS, PLACEMENT_LABELS, type Placement } from "@/lib/phase2b-client";
import { CORE_STORY_TYPES, MAX_THEMES, THEME_MAX_CHARS, isStoryType, type CoreStory } from "@/lib/workspace/stories";

// Up to five tags: the ones offered from the idea as buttons that stay pressed, plus a box for the member's own.
function ThemePicker({ themes, offered, onChange, disabled }: { themes: string[]; offered: string[]; onChange: (next: string[]) => void; disabled?: boolean }) {
  const id = useId();
  const [free, setFree] = useState("");
  const has = (t: string) => themes.some((x) => x.toLowerCase() === t.toLowerCase());
  const shown = [...offered, ...themes.filter((t) => !offered.some((o) => o.toLowerCase() === t.toLowerCase()))];
  const full = themes.length >= MAX_THEMES;
  const toggle = (t: string) => onChange(has(t) ? themes.filter((x) => x.toLowerCase() !== t.toLowerCase()) : full ? themes : [...themes, t]);
  const add = () => { const t = free.trim(); if (!t) return; if (!has(t) && !full) onChange([...themes, t]); setFree(""); };
  return (
    <fieldset disabled={disabled} className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0">
      <legend className="t-compact">Themes ({themes.length} of {MAX_THEMES})</legend>
      {shown.length > 0 && (
        <ul className="flex flex-wrap gap-2">
          {shown.map((t) => (
            <li key={t}><button type="button" aria-pressed={has(t)} disabled={!has(t) && full} onClick={() => toggle(t)}
              className="min-h-11 rounded-[var(--radius)] border border-[var(--border-strong)] px-3 t-compact [overflow-wrap:anywhere] aria-pressed:bg-[var(--surface-2)] aria-pressed:font-medium disabled:opacity-60">
              {has(t) ? "✓ " : ""}{t}</button></li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap items-end gap-2">
        <label htmlFor={`${id}-free`} className="flex min-w-0 grow flex-col gap-1 t-compact">Add your own theme
          <input id={`${id}-free`} className={inputClass} value={free} maxLength={THEME_MAX_CHARS} disabled={full}
            onChange={(e) => setFree(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(); } }} />
        </label>
        <Button type="button" variant="secondary" className="min-h-11" disabled={!free.trim() || full} onClick={add}>Add theme</Button>
      </div>
      {full && <p className="t-metadata text-[var(--text-muted)]">That is five. Remove one to add another.</p>}
    </fieldset>
  );
}

// The editable story card. The member's words, so it sits on paper; every field has a visible label.
export function StoryCardFields({ card, onChange, themes, disabled, showType }: { card: CoreStory; onChange: (next: CoreStory) => void; themes: string[]; disabled?: boolean; showType?: boolean }) {
  const set = <K extends keyof CoreStory>(k: K, v: CoreStory[K]) => onChange({ ...card, [k]: v });
  return (
    <fieldset disabled={disabled} className="paper m-0 flex min-w-0 flex-col gap-3 rounded-[var(--radius)] border border-[var(--border)] p-3 sm:p-4">
      <legend className="t-label tracking-wide text-[var(--text-secondary)]">STORY CARD</legend>
      <label className="flex flex-col gap-1 t-compact">Title<input className={inputClass} value={card.title} maxLength={STORY_LIMITS.title.max} onChange={(e) => set("title", e.target.value)} /></label>
      <label className="flex flex-col gap-1 t-compact">The moment<textarea className={`${taClass} t-editor-body`} rows={3} value={card.moment} maxLength={STORY_LIMITS.moment.max} onChange={(e) => set("moment", e.target.value)} /></label>
      <label className="flex flex-col gap-1 t-compact">Turning point<textarea className={`${taClass} t-editor-body`} rows={2} value={card.turning_point} maxLength={STORY_LIMITS.turning_point.max} onChange={(e) => set("turning_point", e.target.value)} /></label>
      <label className="flex flex-col gap-1 t-compact">Takeaway<textarea className={`${taClass} t-editor-body`} rows={2} value={card.takeaway} maxLength={STORY_LIMITS.takeaway.max} onChange={(e) => set("takeaway", e.target.value)} /></label>
      <label className="flex flex-col gap-1 t-compact">Placement
        <select className={inputClass} value={card.placement} onChange={(e) => set("placement", e.target.value as Placement)}>{PLACEMENTS.map((p) => <option key={p} value={p}>{PLACEMENT_LABELS[p]}</option>)}</select>
      </label>
      {showType && (
        <label className="flex flex-col gap-1 t-compact">Kind of story
          <select className={inputClass} value={card.story_type ?? ""} onChange={(e) => set("story_type", isStoryType(e.target.value) ? e.target.value : null)}>
            <option value="">Not one of the seven</option>
            {CORE_STORY_TYPES.map((t) => <option key={t.type} value={t.type}>{t.label}</option>)}
          </select>
        </label>
      )}
      <ThemePicker themes={card.themes} offered={themes} onChange={(next) => set("themes", next)} />
    </fieldset>
  );
}
