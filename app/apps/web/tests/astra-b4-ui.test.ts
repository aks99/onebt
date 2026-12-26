import { createElement, isValidElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Launch, type LaunchProps } from "@/components/amplify/Launch";
import { ScriptStudio, type StudioProps } from "@/components/write/ScriptStudio";
import type { ScriptDoc } from "@/lib/write/rules";

// Batch 4, on the screen: ASTRA-7 (Script Studio follows the version an action made) and ASTRA-35 (saving the launch
// plan's wording cannot undo a tick). The components are called as functions with the hooks below, as in
// audit-batch-c-ui.test.ts.

const hooks = vi.hoisted(() => ({
  slots: [] as unknown[], cursor: 0, work: Promise.resolve(), effects: [] as (() => void)[], refresh: vi.fn(), replace: vi.fn(),
  saveScriptEdit: vi.fn(), runPass: vi.fn(), restoreVersion: vi.fn(), savePlanText: vi.fn(), setItemDoneById: vi.fn(),
}));
vi.mock("react", async (load) => ({
  ...await load<typeof import("react")>(),
  useState<T>(initial: T | (() => T)) {
    const slot = hooks.cursor++;
    if (!Object.hasOwn(hooks.slots, slot)) hooks.slots[slot] = typeof initial === "function" ? (initial as () => T)() : initial;
    return [hooks.slots[slot], (next: T | ((old: T) => T)) => { hooks.slots[slot] = typeof next === "function" ? (next as (old: T) => T)(hooks.slots[slot] as T) : next; }];
  },
  useMemo: <T>(getValue: () => T) => getValue(),
  // Launch keeps the latest kit and pack in refs (Codex audit, finding 31); a ref is one more slot here.
  useRef<T>(initial: T) {
    const slot = hooks.cursor++;
    if (!Object.hasOwn(hooks.slots, slot)) hooks.slots[slot] = { current: initial };
    return hooks.slots[slot];
  },
  useEffect(effect: () => void | (() => void), deps: unknown[]) {
    const slot = hooks.cursor++;
    const last = hooks.slots[slot] as { deps: unknown[] } | undefined;
    if (last && deps.length === last.deps.length && deps.every((value, i) => Object.is(value, last.deps[i]))) return;
    hooks.effects.push(() => { hooks.slots[slot] = { deps, cleanup: effect() }; });
  },
  useTransition() { return [false, (work: () => Promise<void>) => { hooks.work = work(); }]; },
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: hooks.refresh, replace: hooks.replace }) }));
vi.mock("@/app/(app)/write/actions", () => ({ saveScriptEdit: hooks.saveScriptEdit, runPass: hooks.runPass, restoreVersion: hooks.restoreVersion }));
vi.mock("@/app/(app)/amplify/actions", () => ({ savePlanText: hooks.savePlanText, setItemDoneById: hooks.setItemDoneById }));
vi.mock("@/components/ui/useUnsavedWarning", () => ({ useUnsavedWarning: () => undefined }));
vi.mock("@/components/ui/useBlurSave", () => ({ useBlurSave: () => ({ save: vi.fn() }) }));

function render(component: () => unknown) {
  hooks.cursor = 0; hooks.effects = [];
  const root = component();
  hooks.effects.forEach((effect) => effect());
  return root;
}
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
function button(root: unknown, text: string) {
  const match = elements(root).find(({ props }) => props.onClick && label(props.children) === text);
  expect(match, text).toBeDefined();
  return match!.props;
}
const passSummary = (root: unknown) => elements(root).find(({ props }) => props.onKeep)?.props;
const words = (root: unknown) => elements(root).flatMap(({ props }) => (Array.isArray(props.children) ? props.children : [props.children]).filter((c: unknown) => typeof c === "string")).join(" | ");

beforeEach(() => { vi.resetAllMocks(); vi.stubGlobal("React", { createElement }); hooks.slots = []; });
afterEach(() => vi.unstubAllGlobals());

const doc: ScriptDoc = { sections: [{ id: "hook", kind: "hook", title: "Opening", text: "Version one opening.", target_seconds: 30, ending_point: false, covered_point_ids: [], uncovered: [] }] };
const studio: StudioProps = {
  talkId: "talk", scriptId: "script", outline: null, outlineFinal: true, outlineChangedAfterScript: false, doc, draft: null, versionId: "v1",
  versions: [], lockedVersionId: null, slotMinutes: 5, targetWpm: 150, measuredWpm: null, rubric: null, deadline: null, hasMemberAccess: true, draftsLeft: 2, passesLeft: 5,
};

const textOf = (root: unknown) => elements(root).find(({ props }) => props["aria-label"] === "Section 1 text")!.props;
// A section whose text changed is marked: its coverage was worked out for the old text (A2-M6).
const edited = { sections: [{ ...doc.sections[0], text: "Version one opening, edited.", coverage_checked: false as const }] };
// The same editor shown again by the page: once with what it had, or with the props of another version.
const show = (props: StudioProps) => { render(() => ScriptStudio(props)); return render(() => ScriptStudio(props)); };

it("ASTRA-7 an edit is saved from the version on screen, and the page moves to the version that save made", async () => {
  hooks.saveScriptEdit.mockResolvedValue({ ok: true, data: { versionId: "v3", version: 3 } });
  textOf(render(() => ScriptStudio(studio))).onChange({ target: { value: "Version one opening, edited." } });
  button(render(() => ScriptStudio(studio)), "Save edits").onClick();
  await hooks.work;
  expect(hooks.saveScriptEdit).toHaveBeenCalledExactlyOnceWith("script", edited, "v1", []);
  expect(hooks.replace).toHaveBeenCalledExactlyOnceWith("/write/script?v=v3");
  expect(hooks.refresh).not.toHaveBeenCalled();

  // The note is about v3: it is not shown while v1 is still on screen, it is shown on v3, and it is gone after leaving v3.
  expect(words(show(studio))).not.toContain("Edits saved as a new version.");
  const v3 = { ...studio, versionId: "v3", doc: edited };
  expect(words(show(v3))).toContain("Edits saved as a new version.");
  expect(words(show(studio))).not.toContain("Edits saved as a new version.");
  expect(words(show(v3))).not.toContain("Edits saved as a new version.");
});

it("ASTRA-7 the note shows whichever arrives first: the page moving to the new version, or the action's answer", async () => {
  let answer!: (value: unknown) => void;
  hooks.saveScriptEdit.mockReturnValue(new Promise((done) => { answer = done; }));
  textOf(render(() => ScriptStudio(studio))).onChange({ target: { value: "Version one opening, edited." } });
  button(render(() => ScriptStudio(studio)), "Save edits").onClick();
  // The server refreshed the page onto v3 before the action answered.
  const v3 = { ...studio, versionId: "v3", doc: edited };
  show(v3);
  answer({ ok: true, data: { versionId: "v3", version: 3 } });
  await hooks.work;
  expect(words(show(v3))).toContain("Edits saved as a new version.");
});

it("ASTRA-7 what was typed on one version does not follow to another, even one with the same saved text", () => {
  textOf(render(() => ScriptStudio(studio))).onChange({ target: { value: "Typed on version one, never saved." } });
  const dirty = render(() => ScriptStudio(studio));
  expect(textOf(dirty).value).toBe("Typed on version one, never saved.");
  expect(button(dirty, "Save edits").disabled).toBe(false);
  // v2 is a restored copy: the same saved text as v1. The old fingerprint check alone would have kept the typed text.
  const onV2 = show({ ...studio, versionId: "v2" });
  expect(textOf(onV2).value).toBe("Version one opening.");
  expect(button(onV2, "Save edits").disabled).toBe(true);
  expect(words(onV2)).not.toContain("Unsaved edits.");
});

it("ASTRA-7 a pass runs on the version on screen, and its summary and 'go back' follow to the new version", async () => {
  const notice = "The content guidelines check could not run on this draft. Read it against the guidelines before you use it.";
  hooks.runPass.mockResolvedValue({ ok: true, data: { versionId: "v4", version: 4, notes: ["Shorter sentences."], removed: [], changed: ["hook"], notice } });
  button(render(() => ScriptStudio(studio)), "Simplify").onClick();
  await hooks.work;
  expect(hooks.runPass).toHaveBeenCalledExactlyOnceWith("script", "simplify", "v1");
  expect(hooks.replace).toHaveBeenCalledExactlyOnceWith("/write/script?v=v4");

  const onV4 = show({ ...studio, versionId: "v4" });
  const summary = passSummary(onV4)!;
  expect(summary).toMatchObject({ title: 'After "Simplify"', notes: ["Shorter sentences."], changed: ["hook"], removed: [] });
  expect(words(onV4)).toContain(notice);
  hooks.restoreVersion.mockResolvedValue({ ok: true, data: { versionId: "v5", version: 5 } });
  summary.onGoBack();
  await hooks.work;
  expect(hooks.restoreVersion).toHaveBeenCalledExactlyOnceWith("script", "v1");
  expect(hooks.replace).toHaveBeenLastCalledWith("/write/script?v=v5");
  expect(passSummary(show({ ...studio, versionId: "v5" }))).toBeUndefined();
});

it("ASTRA-7 an action that made no new version stays where it is", async () => {
  hooks.saveScriptEdit.mockResolvedValue({ ok: true, data: { versionId: "v1", version: 0 } });
  textOf(render(() => ScriptStudio(studio))).onChange({ target: { value: "Changed." } });
  button(render(() => ScriptStudio(studio)), "Save edits").onClick();
  await hooks.work;
  expect(hooks.replace).not.toHaveBeenCalled();
  expect(hooks.refresh).toHaveBeenCalledOnce();
  expect(words(render(() => ScriptStudio(studio)))).toContain("Edits saved as a new version.");
});

const launch: LaunchProps = {
  talkId: "talk", publication: "published", publishedUrl: "https://youtu.be/abcDEF123", publishedAt: null, eventName: "TEDxPune", eventDate: null, year: 2027,
  organizerTimeline: null, windowStart: null, windowEnd: null, kit: {}, pack: {}, displayName: "Amara", hasMemberAccess: true, ideaLocked: true, publishedTalks: 0, todayIso: "2027-01-05",
  plan: [{ id: "i1", when: "2027-01-04", text: "Post on LinkedIn.", phase: "launch", done: false }, { id: "i2", when: "2027-01-05", text: "Reply to every comment.", phase: "first_48h", done: false }],
};

it("ASTRA-35 editing the wording, ticking an item, then saving the wording sends only the edited wording", async () => {
  hooks.setItemDoneById.mockResolvedValue({ ok: true, data: { done: 1 } });
  hooks.savePlanText.mockResolvedValue({ ok: true, data: { saved: 1 } });
  button(render(() => Launch(launch)), "Edit the wording").onClick();
  const editing = render(() => Launch(launch));
  const areas = elements(editing).filter(({ props }) => props["aria-label"] === "Plan item");
  expect(areas).toHaveLength(2);
  areas[0].props.onChange({ target: { value: "Post on LinkedIn by nine." } });

  // The member ticks the second item while still editing: saved at once, by id.
  elements(editing).find(({ props }) => props.type === "checkbox" && props["aria-label"] === "Done: Reply to every comment.")!.props.onChange({ target: { checked: true } });
  await hooks.work;
  expect(hooks.setItemDoneById).toHaveBeenCalledExactlyOnceWith("talk", "i2", true);

  // The page refreshed: the server now says the item is done. Saving the wording carries no "done" at all.
  const ticked = { ...launch, plan: [launch.plan[0], { ...launch.plan[1], done: true }] };
  button(render(() => Launch(ticked)), "Save plan").onClick();
  await hooks.work;
  expect(hooks.savePlanText).toHaveBeenCalledExactlyOnceWith("talk", [{ id: "i1", text: "Post on LinkedIn by nine." }]);
  expect(elements(render(() => Launch(ticked))).find(({ props }) => props.type === "checkbox" && props["aria-label"] === "Done: Reply to every comment.")!.props.checked).toBe(true);
});

it("ASTRA-35 saving with no wording changed sends nothing", async () => {
  button(render(() => Launch(launch)), "Edit the wording").onClick();
  button(render(() => Launch(launch)), "Save plan").onClick();
  expect(hooks.savePlanText).not.toHaveBeenCalled();
  expect(elements(render(() => Launch(launch))).filter(({ props }) => props["aria-label"] === "Plan item")).toHaveLength(0);
});
