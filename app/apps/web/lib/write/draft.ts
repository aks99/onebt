import { outlineUsable, type OutlineDoc, type ScriptDoc, type ScriptSection } from "./rules";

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

// A draft is never started from an outline with no usable section: nothing could be written from it (A2-M4).
export function startableOutline(outline: OutlineDoc | null | undefined): boolean {
  return !!outline && outline.sections.length > 0 && outlineUsable(outline);
}

// The outline version a draft in progress was started from is kept with it (scripts.draft_outline_version_id). The
// draft may only be continued while the script stands on that same version. A draft whose origin is not known counts
// as from an earlier outline (A2-H3). Section ids and order matching (draftMatchesOutline) is not enough: an ordinary
// outline edit keeps both and still changes what each section is meant to say.
export function draftFromEarlierOutline(script: { draft_id?: string | null; draft_doc?: unknown; outline_version_id?: string | null; draft_outline_version_id?: string | null } | null | undefined): boolean {
  if (!script || !script.draft_doc || !script.draft_id) return false;
  return !script.draft_outline_version_id || script.draft_outline_version_id !== script.outline_version_id;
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
