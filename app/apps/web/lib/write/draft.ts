import type { OutlineDoc, ScriptDoc, ScriptSection } from "./rules";

// A script draft in progress (build step 15). The draft lives on the script row (scripts.draft_doc) and is
// saved after every section, so closing the tab loses nothing and "Continue writing" picks up at the next
// empty section. One draft has one id; the monthly "script draft" allowance is used once for that id.

export function titleFor(kind: string, purpose: string) {
  return purpose?.length && purpose.length <= 60 ? purpose : ({ hook: "Opening", care: "Why it matters", idea: "The idea", evidence: "Evidence", implication: "What changes", cta: "The ask", close: "Close" } as Record<string, string>)[kind] ?? kind;
}

// An empty draft with one section per outline section, in outline order.
export function skeletonFromOutline(outline: OutlineDoc): ScriptDoc {
  return { sections: outline.sections.map((s) => ({ id: s.id, kind: s.kind, title: titleFor(s.kind, s.purpose), text: "", target_seconds: s.target_seconds, ending_point: s.ending_point, covered_point_ids: [], uncovered: [] })) };
}

// A saved draft is only continued when it was started from this outline: same sections, same order.
// If the member finalized a different outline in between, the old draft is set aside and a new one starts.
export function draftMatchesOutline(draft: ScriptDoc | null | undefined, outline: OutlineDoc): boolean {
  if (!draft || !Array.isArray(draft.sections) || draft.sections.length !== outline.sections.length) return false;
  return draft.sections.every((s, i) => s.id === outline.sections[i].id);
}

export function nextEmptySection(draft: ScriptDoc): ScriptSection | undefined {
  return draft.sections.find((s) => !s.text.trim());
}

export function draftProgress(draft: ScriptDoc | null | undefined): { written: number; total: number; done: boolean } {
  const total = draft?.sections.length ?? 0;
  const written = draft?.sections.filter((s) => s.text.trim()).length ?? 0;
  return { written, total, done: total > 0 && written === total };
}

export function withSection(draft: ScriptDoc, sectionId: string, patch: Pick<ScriptSection, "text" | "covered_point_ids" | "uncovered">): ScriptDoc {
  return { sections: draft.sections.map((s) => (s.id === sectionId ? { ...s, ...patch } : s)) };
}

// The key that makes a retry of the same section in the same draft free: the saved result is returned.
export function sectionKey(draftId: string, sectionId: string) { return `script:${draftId}:${sectionId}`; }
