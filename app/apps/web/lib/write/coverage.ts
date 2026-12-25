import type { OutlineDoc, ScriptDoc, ScriptSection } from "./rules";

// Coverage of a script section (A2-M6). A section's covered and uncovered lists were worked out for the text it had
// then. When the text changes they describe words that may be gone, so the section is marked coverage_checked: false
// and nothing counts its lists until the member settles it ("I checked this section") or an AI pass looks again.
// A section whose text is back to what the saved version had gets that version's state back.

const withoutMark = (s: ScriptSection): ScriptSection => { const { coverage_checked: _gone, ...rest } = s; return rest; };
const needsCheck = (s: ScriptSection) => s.coverage_checked === false;

export function sectionNeedsCheck(s: ScriptSection): boolean { return needsCheck(s); }
export function sectionsWaiting(doc: ScriptDoc | null | undefined): number { return doc ? doc.sections.filter(needsCheck).length : 0; }

// One section's text was typed over. `base` is the saved version the editor started from.
export function editSectionText(base: ScriptDoc | null | undefined, doc: ScriptDoc, sectionId: string, text: string): ScriptDoc {
  return { sections: doc.sections.map((s) => {
    if (s.id !== sectionId) return s;
    const was = base?.sections.find((b) => b.id === sectionId);
    if (!was) return { ...s, text };
    if (was.text === text) return { ...was };
    return { ...s, text, coverage_checked: false };
  }) };
}

// A new version made from `base` (an AI pass, for instance): every section whose text differs from the base one is
// marked; a section with the same text keeps its state.
export function markChangedSections(base: ScriptDoc, next: ScriptDoc): ScriptDoc {
  return { sections: next.sections.map((s) => {
    const was = base.sections.find((b) => b.id === s.id);
    if (!was || was.text === s.text) return s;
    return { ...s, coverage_checked: false };
  }) };
}

// The member says which talking points the section's text covers. The rest are listed as uncovered.
export function settleSection(s: ScriptSection, outlineIds: string[], coveredIds: string[]): ScriptSection {
  const covered = outlineIds.filter((id) => coveredIds.includes(id));
  const why = (id: string) => s.uncovered.find((u) => u.id === id)?.why || "You marked this as not covered.";
  return { ...withoutMark(s), covered_point_ids: covered, uncovered: outlineIds.filter((id) => !covered.includes(id)).map((id) => ({ id, why: why(id) })) };
}

// The server's side of "Save edits". Coverage is never taken from the browser's word, except for the sections the
// member settled: a section with new text is marked, and a section with the same text keeps the saved state.
export function coverageOnSave(base: ScriptDoc, submitted: ScriptDoc, outline: OutlineDoc | null | undefined, settledIds: string[]): ScriptDoc {
  return { sections: submitted.sections.map((s) => {
    const was = base.sections.find((b) => b.id === s.id);
    if (settledIds.includes(s.id)) {
      const ids = outline?.sections.find((o) => o.id === s.id)?.talking_points.map((p) => p.id) ?? [];
      return settleSection(s, ids, s.covered_point_ids ?? []);
    }
    if (!was) return s;
    const kept = { ...withoutMark(s), covered_point_ids: was.covered_point_ids ?? [], uncovered: was.uncovered ?? [], ...(was.coverage_checked === false ? { coverage_checked: false as const } : {}) };
    return was.text === s.text ? kept : { ...kept, coverage_checked: false as const };
  }) };
}
