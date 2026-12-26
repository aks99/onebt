import { createElement, isValidElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ScriptStudio, type StudioProps } from "@/components/write/ScriptStudio";
import type { ScriptDoc } from "@/lib/write/rules";

// Codex integrated audit, Loop 1, Batch A, finding 12: while a fresh draft is being written the editor shows the new
// text, but the page still names the previous saved version. The downloads are made from the saved version, so they
// are held until the two are the same again. The component is called as a function with the hooks below, as in
// astra-b4-ui.test.ts.

const hooks = vi.hoisted(() => ({
  slots: [] as unknown[], cursor: 0, work: Promise.resolve(), effects: [] as (() => void)[], pending: false, refresh: vi.fn(), replace: vi.fn(),
  startScript: vi.fn(), writeNextSection: vi.fn(), saveScriptEdit: vi.fn(),
}));
vi.mock("react", async (load) => ({
  ...await load<typeof import("react")>(),
  useState<T>(initial: T | (() => T)) {
    const slot = hooks.cursor++;
    if (!Object.hasOwn(hooks.slots, slot)) hooks.slots[slot] = typeof initial === "function" ? (initial as () => T)() : initial;
    return [hooks.slots[slot], (next: T | ((old: T) => T)) => { hooks.slots[slot] = typeof next === "function" ? (next as (old: T) => T)(hooks.slots[slot] as T) : next; }];
  },
  useMemo: <T>(getValue: () => T) => getValue(),
  useEffect() { hooks.cursor++; },
  useTransition() { return [hooks.pending, (work: () => Promise<void>) => { hooks.work = work(); }]; },
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: hooks.refresh, replace: hooks.replace }) }));
vi.mock("@/app/(app)/write/actions", () => ({ startScript: hooks.startScript, writeNextSection: hooks.writeNextSection, saveScriptEdit: hooks.saveScriptEdit }));
vi.mock("@/components/ui/useUnsavedWarning", () => ({ useUnsavedWarning: () => undefined }));
vi.mock("@/components/ui/useBlurSave", () => ({ useBlurSave: () => ({ save: vi.fn() }) }));

function render(props: StudioProps) {
  hooks.cursor = 0;
  return ScriptStudio(props);
}
// The same editor shown again by React after a state change.
const show = (props: StudioProps) => { render(props); return render(props); };
function elements(root: unknown) {
  const tree: { type: unknown; props: Record<string, any> }[] = [];
  const visit = (node: unknown) => {
    if (Array.isArray(node)) node.forEach(visit);
    if (isValidElement<Record<string, any>>(node)) { tree.push(node); visit(node.props.children); }
  };
  visit(root);
  return tree;
}
const label = (children: unknown) => (Array.isArray(children) ? children.join("") : children);
const downloads = (root: unknown) => elements(root).filter(({ type, props }) => type === "a" && ["PDF", "Word file", "Plain text for a teleprompter"].includes(String(label(props.children)))).map(({ props }) => props);
// Why the downloads are held is said on the page, under them, not in a hover title.
const onPage = (root: unknown, text: string) => elements(root).some(({ props }) => props.children === text);
const button = (root: unknown, text: string) => elements(root).find(({ props }) => props.onClick && label(props.children) === text)!.props;
const settle = () => new Promise((done) => setTimeout(done, 0));

beforeEach(() => { vi.resetAllMocks(); vi.stubGlobal("React", { createElement }); hooks.slots = []; hooks.pending = false; });
afterEach(() => vi.unstubAllGlobals());

const section = (text: string) => ({ id: "hook", kind: "hook" as const, title: "Opening", text, target_seconds: 30, ending_point: false, covered_point_ids: [], uncovered: [] });
const saved: ScriptDoc = { sections: [section("The script as it was saved.")] };
const fresh: ScriptDoc = { sections: [section("The first section of the new draft.")] };
const studio: StudioProps = {
  talkId: "talk", scriptId: "script", outline: null, outlineFinal: true, outlineChangedAfterScript: true, doc: saved, draft: null, versionId: "v1",
  versions: [], lockedVersionId: null, slotMinutes: 5, targetWpm: 150, measuredWpm: null, rubric: null, deadline: null, hasMemberAccess: true, draftsLeft: 2, passesLeft: 5,
};

it("finding 12: a saved version on screen offers all three downloads of that version", () => {
  expect(downloads(show(studio)).map((link) => link.href)).toEqual(["/api/export/script/v1.pdf", "/api/export/script/v1.docx", "/api/export/script/v1.txt"]);
});

it("finding 12: while a fresh draft is replacing the text, no download of the old version is offered", async () => {
  let finish!: (value: unknown) => void;
  hooks.startScript.mockResolvedValue({ ok: true, data: { scriptId: "script" } });
  hooks.writeNextSection
    .mockResolvedValueOnce({ ok: true, data: { doc: fresh, sectionId: "hook", done: false, notice: null } })
    .mockReturnValueOnce(new Promise((done) => { finish = done; }));
  button(show(studio), "Draft again from my finalized outline").onClick();
  // Drafting again over a script says what it does first; the member confirms.
  elements(show(studio)).find(({ props }) => props.onYes)!.props.onYes();
  await settle();

  // The first new section is on screen; the page still names v1, the version the files would be made from.
  const during = show(studio);
  expect(elements(during).find(({ props }) => props["aria-label"] === "Section 1 text")!.props.value).toBe("The first section of the new draft.");
  const held = downloads(during);
  expect(held).toHaveLength(3);
  for (const link of held) {
    expect(link.href).toBeUndefined();
    expect(link["aria-disabled"]).toBe(true);
    expect(link.title).toBeUndefined();
  }
  expect(onPage(during, "A new draft is being written. The file is ready when the draft is complete.")).toBe(true);

  // The draft is complete and saved as v2: the page moves to it, and the downloads are of v2.
  finish({ ok: true, data: { doc: fresh, sectionId: "hook", done: true, versionId: "v2", notice: null } });
  await hooks.work;
  expect(hooks.replace).toHaveBeenCalledWith("/write/script?v=v2");
  const after = downloads(show({ ...studio, versionId: "v2", doc: fresh, outlineChangedAfterScript: false }));
  expect(after.map((link) => link.href)).toEqual(["/api/export/script/v2.pdf", "/api/export/script/v2.docx", "/api/export/script/v2.txt"]);
});

it("finding 12: unsaved edits and a step that is still running hold the downloads too, each with its own reason", () => {
  elements(show(studio)).find(({ props }) => props["aria-label"] === "Section 1 text")!.props.onChange({ target: { value: "Edited and not saved." } });
  const held = () => { const root = show(studio); expect(downloads(root)).toHaveLength(3); for (const link of downloads(root)) expect(link.href).toBeUndefined(); return root; };
  expect(onPage(held(), "Save your edits first. The file is made from the saved version.")).toBe(true);

  hooks.slots = []; hooks.pending = true;
  expect(onPage(held(), "Wait for this step to finish. The file is made from the saved version.")).toBe(true);
});
