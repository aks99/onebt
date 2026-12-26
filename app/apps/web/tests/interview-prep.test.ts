import { beforeEach, expect, it, vi } from "vitest";
import { createElement, isValidElement } from "react";
import { InterviewPrep } from "@/components/find/InterviewPrep";
import { INTERVIEW_QUESTIONS } from "@/lib/phase2b-client";

const hooks = vi.hoisted(() => ({
  state: [] as unknown[],
  index: 0,
  work: Promise.resolve(),
  feedback: vi.fn(),
  save: vi.fn(),
}));
vi.mock("react", async (load) => ({
  ...await load<typeof import("react")>(),
  useState<T>(initial: T | (() => T)) {
    const slot = hooks.index++;
    if (!Object.hasOwn(hooks.state, slot)) hooks.state[slot] = typeof initial === "function" ? (initial as () => T)() : initial;
    const set = (next: T | ((prev: T) => T)) => {
      hooks.state[slot] = typeof next === "function" ? (next as (prev: T) => T)(hooks.state[slot] as T) : next;
    };
    return [hooks.state[slot], set];
  },
  useRef<T>(initial: T) {
    const slot = hooks.index++;
    return hooks.state[slot] ?? (hooks.state[slot] = { current: initial });
  },
  useTransition() {
    return [false, (work: () => Promise<void>) => { hooks.work = work(); }];
  },
}));
vi.mock("@onebigtalk/ui", () => ({ Button: () => null, Card: () => null }));
vi.mock("@/components/amplify/shared", () => ({ LinterNotice: () => null, MsgBanner: () => null, Notice: () => null, PageHead: () => null, inputClass: "", taClass: "" }));
vi.mock("@/components/ui/GuidedHint", () => ({ GuidedHint: () => null }));
vi.mock("@/lib/phase2b-client", async (load) => ({
  ...await load<typeof import("@/lib/phase2b-client")>(),
  callPhase2bAi: hooks.feedback,
  postPhase2b: hooks.save,
}));

function controls() {
  hooks.index = 0;
  const elements: { type: unknown; props: Record<string, any> }[] = [];
  function visit(node: unknown) {
    if (Array.isArray(node)) node.forEach(visit);
    if (isValidElement<Record<string, any>>(node)) {
      elements.push(node);
      visit(node.props.children);
    }
  }
  visit(InterviewPrep({ talkId: "talk", lockedIdea: "Idea", initial: [] }));
  return {
    change: (type: string, value: string) => elements.find((el) => el.type === type)!.props.onChange({ target: { value } }),
    click: (label: string) => elements.find((el) => el.props.children === label && el.props.onClick)!.props.onClick(),
    shownFeedback: elements.find(({ props }) => props.fb && !props.compact)?.props.fb,
  };
}

const answer = "The original answer is long enough to get feedback.";
const feedback = { strength: "Specific example", tighten: "Shorten the ending", follow_up: "Why?", score: 4 };

beforeEach(() => {
  // Execute the component's handlers with fresh hook state, without a browser renderer.
  vi.stubGlobal("React", { createElement });
  hooks.state = [];
  hooks.feedback.mockReset().mockResolvedValue({ ok: true, data: feedback });
  hooks.save.mockReset().mockResolvedValue({ ok: true });
});

it.each(["select", "textarea"])("BUG-29 clears feedback after changing the %s and saves the edited text without it", async (field) => {
  controls().change("textarea", answer);
  controls().click("Get feedback from our system");
  await hooks.work;
  expect(controls().shownFeedback).toEqual(feedback);

  const question = field === "select" ? INTERVIEW_QUESTIONS[1] : INTERVIEW_QUESTIONS[0];
  const edited = field === "textarea" ? "A different enough answer." : answer;
  controls().change(field, field === "select" ? question : edited);
  expect(controls().shownFeedback).toBeUndefined();
  controls().click("Save to log");
  await hooks.work;
  expect(hooks.save).toHaveBeenCalledWith({ kind: "interview_save", talkId: "talk", question, answer: edited, feedback: null });
});

it("BUG-29 discards late feedback even after switching back to the evaluated question", async () => {
  let resolve!: (value: unknown) => void;
  hooks.feedback.mockReturnValueOnce(new Promise((r) => { resolve = r; }));
  controls().change("textarea", answer);
  controls().click("Get feedback from our system");
  const pending = hooks.work;
  controls().change("select", INTERVIEW_QUESTIONS[1]);
  controls().change("select", INTERVIEW_QUESTIONS[0]);
  resolve({ ok: true, data: feedback });
  await pending;
  expect(controls().shownFeedback).toBeUndefined();
  controls().click("Save to log");
  await hooks.work;
  expect(hooks.save).toHaveBeenCalledWith({
    kind: "interview_save", talkId: "talk", question: INTERVIEW_QUESTIONS[0], answer, feedback: null,
  });
});

it("BUG-29 saves feedback together with the exact evaluated question and answer", async () => {
  controls().change("select", "__custom");
  controls().change("input", "  How will the audience use your idea?  ");
  controls().change("textarea", `  ${answer}  `);
  controls().click("Get feedback from our system");
  await hooks.work;
  controls().click("Save to log");
  await hooks.work;
  const input = { question: "How will the audience use your idea?", answer };
  expect(hooks.feedback).toHaveBeenCalledWith("interview_feedback", "talk", { locked_idea: "Idea", ...input }, null);
  expect(hooks.save).toHaveBeenCalledWith({ kind: "interview_save", talkId: "talk", ...input, feedback });
});
