import { createElement, isValidElement } from "react";
import { DrillCard, type DrillCardProps } from "@onebigtalk/ui";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DrillRunner } from "@/components/deliver/DrillRunner";
import { ScriptStudio, type StudioProps } from "@/components/write/ScriptStudio";
import { ClipsQuotes } from "@/components/amplify/ClipsQuotes";
import type { BeatRow } from "@/lib/deliver/rules";
import type { ScriptDoc } from "@/lib/write/rules";

const hooks = vi.hoisted(() => ({
  slots: [] as unknown[], cursor: 0, work: Promise.resolve(), effects: [] as (() => void)[],
  startScript: vi.fn(), nextSection: vi.fn(), refresh: vi.fn(), replace: vi.fn(), drillResult: vi.fn(), logDrill: vi.fn(), saveKit: vi.fn(),
}));
vi.mock("react", async (load) => ({
  ...await load<typeof import("react")>(),
  useState<T>(initial: T | (() => T)) {
    const slot = hooks.cursor++;
    if (!Object.hasOwn(hooks.slots, slot)) hooks.slots[slot] = typeof initial === "function" ? (initial as () => T)() : initial;
    return [hooks.slots[slot], (next: T | ((old: T) => T)) => {
      hooks.slots[slot] = typeof next === "function" ? (next as (old: T) => T)(hooks.slots[slot] as T) : next;
    }];
  },
  useRef<T>(initial: T) {
    const slot = hooks.cursor++;
    return hooks.slots[slot] ?? (hooks.slots[slot] = { current: initial });
  },
  useMemo: <T>(getValue: () => T) => getValue(),
  useEffect(effect: () => void | (() => void), deps: unknown[]) {
    const slot = hooks.cursor++;
    const last = hooks.slots[slot] as { deps: unknown[]; cleanup?: () => void } | undefined;
    if (last && deps.length === last.deps.length && deps.every((value, i) => Object.is(value, last.deps[i]))) return;
    hooks.effects.push(() => {
      last?.cleanup?.();
      hooks.slots[slot] = { deps, cleanup: effect() };
    });
  },
  useTransition() {
    return [false, (work: () => Promise<void>) => { hooks.work = work(); }];
  },
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: hooks.refresh, replace: hooks.replace }) }));
vi.mock("@/app/(app)/write/actions", () => ({ startScript: hooks.startScript, writeNextSection: hooks.nextSection }));
vi.mock("@/app/(app)/deliver/actions", () => ({ drillResult: hooks.drillResult, logDrillBlock: hooks.logDrill }));
vi.mock("@/components/ui/useUnsavedWarning", () => ({ useUnsavedWarning: () => undefined }));
vi.mock("@/components/ui/useBlurSave", () => ({ useBlurSave: () => ({ save: vi.fn() }) }));
vi.mock("@/lib/phase2-client", async (load) => ({
  ...await load<typeof import("@/lib/phase2-client")>(),
  postAmplify: hooks.saveKit,
  createSaveQueue: () => ({ save: (...args: unknown[]) => hooks.saveKit(...args) }),
}));

function render(component: () => unknown) {
  hooks.cursor = 0;
  hooks.effects = [];
  const root = component();
  hooks.effects.forEach((effect) => effect());
  return root;
}
function elements(root: unknown) {
  const tree: { type: unknown; props: Record<string, any> }[] = [];
  function visit(node: unknown) {
    if (Array.isArray(node)) node.forEach(visit);
    if (isValidElement<Record<string, any>>(node)) {
      tree.push(node);
      visit(node.props.children);
    }
  }
  visit(root);
  return tree;
}
function control(root: unknown, label: string) {
  const match = elements(root).find(({ props }) => props.onClick &&
    (props.children === label || (Array.isArray(props.children) && props.children[0] === label)));
  expect(match, label).toBeDefined();
  return match!.props;
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("React", { createElement });
  hooks.slots = [];
});
afterEach(() => vi.unstubAllGlobals());

const doc: ScriptDoc = { sections: [{
  id: "hook", kind: "hook", title: "Opening", text: "Old opening.", target_seconds: 30,
  ending_point: false, covered_point_ids: [], uncovered: [],
}] };
const studio: StudioProps = {
  talkId: "talk", scriptId: "existing", outline: null, outlineFinal: true, outlineChangedAfterScript: true,
  doc, draft: null, versionId: "ver-1", versions: [], lockedVersionId: null, slotMinutes: 5, targetWpm: 150,
  measuredWpm: null, rubric: null, deadline: null, hasMemberAccess: true, draftsLeft: 2, passesLeft: 5,
};

it("BUG-12 the fresh-draft button rebinds an existing script before writing any sections", async () => {
  hooks.startScript.mockResolvedValue({ ok: true, data: { scriptId: "bound" } });
  hooks.nextSection.mockResolvedValue({ ok: true, data: { done: true, doc, sectionId: "hook", versionId: "ver-2" } });
  const fresh = control(render(() => ScriptStudio(studio)), "Draft again from my finalized outline");
  expect(fresh.disabled).toBe(false);
  fresh.onClick();
  // Drafting again over a script says what it does first; the member confirms.
  elements(render(() => ScriptStudio(studio))).find(({ props }) => props.onYes)!.props.onYes();
  await hooks.work;
  expect(hooks.startScript).toHaveBeenCalledWith("talk");
  expect(hooks.nextSection).toHaveBeenCalledWith("bound");
  expect(hooks.startScript).toHaveBeenCalledBefore(hooks.nextSection);
});

const rows: BeatRow[] = [1, 2].map((order) => ({
  id: `beat-${order}`, order, section_id: "hook", text: `Beat ${order} text`, first_words: `Beat ${order} text`,
  purpose: null, target_seconds: 15, stage_note: null, state: "new", due: true, next_review_at: "2027-01-09",
  interval_days: 1, hits: 0, misses: 0,
}));

it("BUG-17 ignores a second result before React can disable the controls and accepts one on the next beat", async () => {
  let complete!: (value: unknown) => void;
  hooks.drillResult.mockReturnValueOnce(new Promise((resolve) => { complete = resolve; }))
    .mockResolvedValue({ ok: true, data: { next_review_at: "2027-01-10" } });
  const card = () => elements(render(() => DrillRunner({ kind: "cue_cards", rows, onlyDue: false, sample: false, talkId: "talk" })))
    .find(({ type }) => type === DrillCard)!.props as unknown as DrillCardProps;
  const first = card();
  first.onResult("hit");
  first.onResult("miss");
  first.onSkip?.();
  first.onEnd?.();
  expect(hooks.drillResult).toHaveBeenCalledExactlyOnceWith("beat-1", "hit");
  expect(card()).toMatchObject({ index: 0, savingResult: true });
  complete({ ok: true, data: { next_review_at: "2027-01-10" } });
  await vi.waitFor(() => expect(card().index).toBe(1));
  card().onResult("miss");
  expect(hooks.drillResult).toHaveBeenNthCalledWith(2, "beat-2", "miss");
});

it("BUG-17 ignores held keys and disables both result controls during the save", () => {
  const window = new EventTarget();
  vi.stubGlobal("window", window);
  vi.stubGlobal("HTMLElement", class {});
  const result = vi.fn();
  const props: DrillCardProps = { kind: "cue_cards", beatText: "First words", firstWords: "First words", index: 0, total: 2, onResult: result };
  const press = (key: string, repeat: boolean) => window.dispatchEvent(Object.assign(new Event("keydown"), { key, repeat }));
  press("g", false);
  render(() => DrillCard(props));
  press("g", false);
  press("g", true);
  press("m", true);
  const saving = render(() => DrillCard({ ...props, savingResult: true }));
  expect(control(saving, "Got it ").disabled).toBe(true);
  expect(control(saving, "Missed ").disabled).toBe(true);
  press("m", false);
  expect(result).toHaveBeenCalledExactlyOnceWith("hit");
});

it("BUG-22 saves an empty clip plan and an empty quote and carousel kit after clearing both editors", async () => {
  hooks.saveKit.mockResolvedValue({ ok: true, data: { id: "plan", revision: 4 } });
  const view = () => render(() => ClipsQuotes({
    talkId: "talk", initialPlan: { id: "plan", revision: 3 }, scriptText: "Text", scriptLocked: false, speakerName: "Speaker",
    initialClips: [{ title: "Clip", start_cue: "start", end_cue: "end", duration_seconds: 12, hook: "hook", quotable_line: "quote", post_text: "post" }],
    initialQuotes: [{ text: "Quote" }],
    initialCarousel: [{ slide: 1, heading: "Heading", body: "Text" }],
  }));
  expect(control(view(), "Save clip plan").disabled).toBe(true);
  control(view(), "Remove").onClick();
  const saveClip = control(view(), "Save clip plan");
  expect(saveClip.disabled).toBe(false);
  saveClip.onClick();
  await hooks.work;
  expect(hooks.saveKit).toHaveBeenCalledWith("clip_plan", "talk", { clips: [], plan_id: "plan", revision: 3 });
  expect(control(view(), "Save clip plan").disabled).toBe(true);

  control(view(), "Remove").onClick();
  control(view(), "Clear carousel").onClick();
  const saveQuote = control(view(), "Save quote kit");
  expect(saveQuote.disabled).toBe(false);
  saveQuote.onClick();
  await hooks.work;
  expect(hooks.saveKit).toHaveBeenCalledWith("quote_kit", "talk", { quotes: [], carousel: [] });
  expect(control(view(), "Save quote kit").disabled).toBe(true);
});

it("NEW-7 names the plan it last saved, and keeps the change unsaved when the server reports a conflict", async () => {
  const clip = { title: "Clip", start_cue: "start", end_cue: "end", duration_seconds: 12, hook: "hook", quotable_line: "quote", post_text: "post" };
  const view = () => render(() => ClipsQuotes({
    talkId: "talk", scriptText: "Text", scriptLocked: false, speakerName: "Speaker",
    initialClips: [clip, clip], initialPlan: { id: "loaded", revision: 1 }, initialQuotes: [], initialCarousel: [],
  }));
  hooks.saveKit.mockResolvedValueOnce({ ok: true, data: { id: "saved", revision: 1 } });
  control(view(), "Remove").onClick();
  control(view(), "Save clip plan").onClick();
  await hooks.work;
  hooks.saveKit.mockResolvedValueOnce({ ok: false, code: "CLIP_PLAN_CHANGED", message: "Changed in another tab." });
  control(view(), "Remove").onClick();
  control(view(), "Save clip plan").onClick();
  await hooks.work;
  expect(hooks.saveKit).toHaveBeenLastCalledWith("clip_plan", "talk", { clips: [], plan_id: "saved", revision: 1 });
  expect(control(view(), "Save clip plan").disabled).toBe(false);
});
