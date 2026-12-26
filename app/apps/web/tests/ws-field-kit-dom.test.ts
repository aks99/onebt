// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { FieldTools } from "@/components/workspace/FieldTools";
import { ProvenancePill } from "@/components/workspace/ProvenancePill";
import { DraftDisclosure } from "@/components/workspace/DraftDisclosure";
import { YourTurn } from "@/components/workspace/YourTurn";

const mocks = vi.hoisted(() => ({ polishField: vi.fn(), listVersions: vi.fn(), restoreVersion: vi.fn() }));
vi.mock("@/lib/workspace/field-actions", () => mocks);

const h = React.createElement;
const flush = () => act(async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); });
const deferred = <T,>() => { let resolve!: (v: T) => void; const promise = new Promise<T>((r) => { resolve = r; }); return { promise, resolve }; };
beforeEach(() => {
  vi.resetAllMocks(); vi.stubGlobal("React", React);
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ founding_seats_remaining: null, paused: false }))));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); document.body.innerHTML = ""; });

const ok = (o: Partial<{ suggestion: string; changed: boolean; notes: string[]; generation: string; notice: string | null }> = {}) =>
  ({ ok: true, data: { suggestion: "A tighter version of the sentence.", changed: true, notes: ["Cut two filler words"], generation: "g1", notice: null, ...o } });
const MINE = "my own sentence that is long enough to polish";
function tools(over: Record<string, unknown> = {}) {
  const onApply = vi.fn();
  const props = { talkId: "t1", fieldKey: "sentence.promise", label: "Speaker Promise", value: MINE, onApply, ...over };
  const r = render(h(FieldTools, props as never));
  return { onApply, props, rerender: (o: Record<string, unknown> = {}) => r.rerender(h(FieldTools, { ...props, ...o } as never)) };
}
const press = (name: RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const V = (id: string, value: string, source = "member") => ({ id, field_key: "sentence.promise", value, source, created_at: "2027-01-05T12:00:00Z" });

describe("provenance pills", () => {
  it("read exactly From OneBigTalk for system and polish, Your edit for member", () => {
    render(h("div", null, h(ProvenancePill, { source: "system" }), h(ProvenancePill, { source: "polish" }), h(ProvenancePill, { source: "member" })));
    expect(screen.getAllByText("From OneBigTalk")).toHaveLength(2);
    expect(screen.getAllByText("Your edit")).toHaveLength(1);
  });
});

describe("polish", () => {
  it("shows a suggestion and writes nothing until Use this", async () => {
    mocks.polishField.mockResolvedValue(ok());
    const { onApply } = tools();
    press(/^Fix grammar/); await flush();
    expect(mocks.polishField).toHaveBeenCalledWith(expect.objectContaining({ talkId: "t1", fieldKey: "sentence.promise", text: MINE, mode: "grammar" }));
    expect(screen.getByText("A tighter version of the sentence.")).toBeTruthy();
    expect(onApply).not.toHaveBeenCalled();
    press(/^Use this/); await flush();
    expect(onApply).toHaveBeenCalledWith("A tighter version of the sentence.", "polish");
    expect(screen.queryByText("A tighter version of the sentence.")).toBeNull();
  });

  it("Keep mine closes the panel and applies nothing", async () => {
    mocks.polishField.mockResolvedValue(ok());
    const { onApply } = tools();
    press(/^Make it stronger/); await flush();
    press(/^Keep mine/);
    expect(screen.queryByText("A tighter version of the sentence.")).toBeNull();
    expect(onApply).not.toHaveBeenCalled();
  });

  it("marks a suggestion as based on earlier text when the box changed, and does not hide that", async () => {
    mocks.polishField.mockResolvedValue(ok());
    const t = tools();
    press(/^Fix grammar/); await flush();
    expect(screen.queryByText(/based on your earlier text/)).toBeNull();
    t.rerender({ value: `${MINE} and I kept typing` });
    expect(screen.getByText(/based on your earlier text/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Use this anyway/ })).toBeTruthy();
    expect(t.onApply).not.toHaveBeenCalled();
  });

  it("marks an answer as based on earlier text when the member typed while the request ran", async () => {
    const d = deferred<ReturnType<typeof ok>>();
    mocks.polishField.mockReturnValue(d.promise);
    const t = tools();
    press(/^Fix grammar/);
    t.rerender({ value: `${MINE} plus more` });
    d.resolve(ok()); await flush();
    expect(screen.getByText(/based on your earlier text/)).toBeTruthy();
  });

  it("says plainly when nothing changed and offers nothing to apply", async () => {
    mocks.polishField.mockResolvedValue(ok({ suggestion: MINE, changed: false, notes: [] }));
    tools();
    press(/^Fix grammar/); await flush();
    expect(screen.getByText(/Nothing to change/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Use this/ })).toBeNull();
  });

  it("does not offer polish for too little text, says why, and keeps previous versions open", () => {
    const t = tools({ value: "too short" });
    expect((screen.getByRole("button", { name: /^Fix grammar/ }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/Write a full sentence first/)).toBeTruthy();
    expect((screen.getByRole("button", { name: /^Previous versions/ }) as HTMLButtonElement).disabled).toBe(false);
    t.rerender({ value: MINE });
    expect((screen.getByRole("button", { name: /^Make it stronger/ }) as HTMLButtonElement).disabled).toBe(false);
  });
  it("a slow answer to an older request never replaces a newer one", async () => {
    const a = deferred<ReturnType<typeof ok>>(), b = deferred<ReturnType<typeof ok>>();
    mocks.polishField.mockReturnValueOnce(a.promise).mockReturnValueOnce(b.promise);
    tools();
    press(/^Fix grammar/);
    press(/^Make it stronger/);
    b.resolve(ok({ suggestion: "The newer answer.", generation: "gB" })); await flush();
    a.resolve(ok({ suggestion: "The older answer.", generation: "gA" })); await flush();
    expect(screen.getByText("The newer answer.")).toBeTruthy();
    expect(screen.queryByText("The older answer.")).toBeNull();
  });

  it("sends the generation on screen as replaces on a second polish, and nothing on the first", async () => {
    mocks.polishField.mockResolvedValueOnce(ok({ generation: "g-first" })).mockResolvedValueOnce(ok({ suggestion: "Second.", generation: "g-second" }));
    tools();
    press(/^Fix grammar/); await flush();
    expect(mocks.polishField.mock.calls[0][0].replaces).toBeUndefined();
    press(/^Make it stronger/); await flush();
    expect(mocks.polishField.mock.calls[1][0].replaces).toBe("g-first");
  });

  it("shows the server's notice beside the suggestion and passes maxWords", async () => {
    mocks.polishField.mockResolvedValue(ok({ notice: "Check this against the content guidelines." }));
    tools({ maxWords: 40 });
    press(/^Fix grammar/); await flush();
    expect(screen.getByText("Check this against the content guidelines.")).toBeTruthy();
    expect(mocks.polishField.mock.calls[0][0].maxWords).toBe(40);
  });

  it("shows a plain error, and the upgrade sheet when a plan is required", async () => {
    mocks.polishField.mockResolvedValueOnce({ ok: false, code: "TEXT_TOO_SHORT", message: "Write a little more first." });
    tools();
    press(/^Fix grammar/); await flush();
    expect(screen.getByRole("alert").textContent).toContain("Write a little more first.");
    mocks.polishField.mockResolvedValueOnce({ ok: false, code: "PLAN_REQUIRED", message: "Polish is part of membership." });
    press(/^Fix grammar/); await flush();
    expect(screen.getByText(/Polish is part of membership/)).toBeTruthy();
  });
});

describe("previous versions", () => {
  it("loads on first open only, labelled with the count, and shows date, pill and the first 140 characters", async () => {
    const long = "x".repeat(200);
    mocks.listVersions.mockResolvedValue({ ok: true, data: [V("v1", long, "system"), V("v2", "short one")] });
    tools({ count: 2 });
    const btn = screen.getByRole("button", { name: /^Previous versions \(2\)/ });
    expect(btn.getAttribute("aria-expanded")).toBe("false");
    expect(mocks.listVersions).not.toHaveBeenCalled();
    fireEvent.click(btn); await flush();
    expect(btn.getAttribute("aria-expanded")).toBe("true");
    expect(btn.getAttribute("aria-controls")).toBeTruthy();
    expect(document.getElementById(btn.getAttribute("aria-controls")!)).toBeTruthy();
    expect(screen.getByText(`${"x".repeat(140)}…`)).toBeTruthy();
    expect(screen.getByText("From OneBigTalk")).toBeTruthy();
    expect(screen.getByText("Your edit")).toBeTruthy();
    expect(screen.getAllByText("Jan 5, 2027")).toHaveLength(2);
    fireEvent.click(btn); fireEvent.click(btn); await flush();
    expect(mocks.listVersions).toHaveBeenCalledTimes(1);
  });

  it("without a count the label reads Previous versions", () => {
    tools();
    expect(screen.getByRole("button", { name: /^Previous versions/ }).textContent).toBe("Previous versions");
  });

  it("a failed load shows an ErrorNote with a retry that loads again", async () => {
    mocks.listVersions.mockResolvedValueOnce({ ok: false, code: "TRY_AGAIN", message: "x" }).mockResolvedValueOnce({ ok: true, data: [V("v1", "back again")] });
    tools();
    press(/^Previous versions/); await flush();
    expect(screen.getByRole("alert").textContent).toContain("Could not load");
    press(/^Try again/); await flush();
    expect(screen.getByText("back again")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("Put this back calls restoreVersion, then onApply with the value and source, then the list reloads", async () => {
    mocks.listVersions.mockResolvedValue({ ok: true, data: [V("v1", "old words", "system")] });
    mocks.restoreVersion.mockResolvedValue({ ok: true, data: { value: "old words", source: "system" } });
    const { onApply } = tools();
    press(/^Previous versions/); await flush();
    press(/^Put this back/); await flush();
    expect(mocks.restoreVersion).toHaveBeenCalledWith("t1", "sentence.promise", "v1");
    expect(onApply).toHaveBeenCalledWith("old words", "system");
    expect(mocks.listVersions).toHaveBeenCalledTimes(2);
  });

  it("a refused restore does not call onApply", async () => {
    mocks.listVersions.mockResolvedValue({ ok: true, data: [V("v1", "old words")] });
    mocks.restoreVersion.mockResolvedValue({ ok: false, code: "NOT_RESTORED", message: "Nothing was put back. Too long." });
    const { onApply } = tools();
    press(/^Previous versions/); await flush();
    press(/^Put this back/); await flush();
    expect(onApply).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toContain("Nothing was put back");
  });

  it("after Use this with the list closed, it reloads when next opened", async () => {
    mocks.listVersions.mockResolvedValue({ ok: true, data: [V("v1", "one")] });
    mocks.polishField.mockResolvedValue(ok());
    tools();
    press(/^Previous versions/); await flush();
    press(/^Previous versions/); await flush();   // closed again
    expect(mocks.listVersions).toHaveBeenCalledTimes(1);
    press(/^Fix grammar/); await flush();
    press(/^Use this/); await flush();
    press(/^Previous versions/); await flush();
    expect(mocks.listVersions).toHaveBeenCalledTimes(2);
  });
});

describe("accessibility", () => {
  it("every button is at least 44px tall and its name holds its visible words and the field label", async () => {
    mocks.polishField.mockResolvedValue(ok());
    tools();
    press(/^Fix grammar/); await flush();
    for (const b of screen.getAllByRole("button")) {
      expect(b.className).toMatch(/min-h-12/);
      const visible = (b.textContent ?? "").trim();
      expect(b.getAttribute("aria-label") ?? visible).toContain(visible);
      expect(b.getAttribute("aria-label")).toContain("Speaker Promise");
    }
  });

  it("rows wrap and nothing is a fixed width", () => {
    const { container } = render(h(FieldTools, { talkId: "t", fieldKey: "k", label: "L", value: "v", onApply: vi.fn() } as never));
    expect(container.querySelector(".flex-wrap")).toBeTruthy();
    expect(container.innerHTML).not.toMatch(/\sw-\[\d+px\]/);
  });
});

describe("DraftDisclosure and YourTurn", () => {
  it("is a native details with From OneBigTalk and the one-line summary, closed unless asked", () => {
    const { container } = render(h(DraftDisclosure, { title: "Draft promise", summary: "Three sentences about teachers.", children: h("p", null, "Body") }));
    const d = container.querySelector("details")!;
    expect(d.hasAttribute("open")).toBe(false);
    const s = d.querySelector("summary")!;
    expect(s.textContent).toContain("From OneBigTalk: Draft promise");
    expect(s.textContent).toContain("Three sentences about teachers.");
    cleanup();
    const o = render(h(DraftDisclosure, { title: "T", summary: "S", defaultOpen: true, children: "x" }));
    expect(o.container.querySelector("details")!.hasAttribute("open")).toBe(true);
  });

  it("YourTurn is a labelled paper box with an edge", () => {
    const { container } = render(h(YourTurn, { hint: "Write it your way.", children: h("textarea", { "aria-label": "mine" }) }));
    const box = screen.getByRole("region", { name: "YOUR TURN" });
    expect(box.className).toMatch(/\bpaper\b/);
    expect(box.className).toContain("border-[var(--border)]");
    expect(within(box).getByLabelText("mine")).toBeTruthy();
    expect(container.textContent).toContain("Write it your way.");
  });
});
