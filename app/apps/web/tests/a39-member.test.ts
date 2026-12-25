import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const hoisted = vi.hoisted(() => ({
  setCookies: [] as Array<[string, string, unknown]>,
  redirectTo: { current: "" },
  verifyOtp: vi.fn(),
  talksResult: { current: { data: null as unknown, error: null as unknown } },
  listResult: { current: { data: null as unknown, error: null as unknown } },
  rpc: vi.fn(),
  talkRow: { current: { published_url: "https://www.youtube.com/watch?v=oldvideo123" } as { published_url: string } | null },
  profileUpdate: vi.fn(),
  eventRead: { current: { data: [] as unknown[], error: null as unknown } },
  profileRead: { current: { data: null as unknown, error: null as unknown } },
}));

vi.mock("next/server", async (orig) => ({ ...(await orig<typeof import("next/server")>()), after: () => undefined }));
vi.mock("@/lib/supabase/admin", () => ({ supabaseAdmin: () => ({}) }));
vi.mock("@/lib/email/notify", () => ({ notifyMember: vi.fn() }));
vi.mock("@/lib/analytics/server", () => ({ track: vi.fn(), trackLater: vi.fn() }));
vi.mock("@/lib/preview/server", () => ({ activePreviewRole: async () => null }));
vi.mock("@/lib/security/loginCodeLimit", () => ({ loginCodeAllowed: async () => true }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { hoisted.redirectTo.current = to; throw new Error("NEXT_REDIRECT"); } }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined, getAll: () => [], set: (n: string, v: string, o: unknown) => { hoisted.setCookies.push([n, v, o]); } }),
  headers: async () => new Headers({ "x-forwarded-for": "203.0.113.9" }),
}));

// One fake client for every table. A query is a chain that ends in maybeSingle() or is awaited.
function chain(result: () => unknown) {
  const q: any = new Proxy(() => undefined, {
    get: (_t, prop) => (prop === "then" ? (res: (v: unknown) => unknown) => Promise.resolve(result()).then(res) : prop === "maybeSingle" ? async () => result() : () => q),
  });
  return q;
}
function client() {
  return {
    auth: { verifyOtp: hoisted.verifyOtp, getUser: async () => ({ data: { user: { id: "u1" } } }) },
    rpc: hoisted.rpc,
    from: (table: string) => {
      if (table === "talks") return { select: (cols: string) => chain(() => (cols === "published_url" ? { data: hoisted.talkRow.current, error: null } : hoisted.talksResult.current)) };
      if (table === "profiles") return { update: (v: unknown) => { hoisted.profileUpdate(v); return chain(() => ({ data: { user_id: "u1" }, error: null })); }, select: () => chain(() => hoisted.profileRead.current.data === null && !hoisted.profileRead.current.error ? { data: { expectation_acknowledged_at: "2026-01-01" }, error: null } : hoisted.profileRead.current) };
      return { select: () => chain(() => ({ data: null, error: null })) };
    },
  };
}
vi.mock("@/lib/supabase/server", () => ({ supabaseServer: async () => client(), currentUser: async () => ({ id: "u1", created_at: "2026-12-01T00:00:00Z" }) }));

import { verifyLoginCode } from "@/app/(auth)/login/actions";
import { newAccountLanding } from "@/lib/auth/afterLogin";
import { PREVIEW_COOKIE } from "@/lib/preview/gate";
import { TalkLoadError, actionableSavedEvents, currentTalk, listTalks } from "@/lib/talks";
import { nextBestAction, type JourneyInput } from "@/lib/journey/recommender";
import { overdueLine, selectDeadlines } from "@/lib/journey/deadlines";
import { startTalk } from "@/app/onboarding/actions";

const ROOT = resolve(__dirname, "..");
const read = (f: string) => readFileSync(resolve(ROOT, f), "utf8");

beforeEach(() => {
  hoisted.setCookies.length = 0;
  hoisted.redirectTo.current = "";
  hoisted.verifyOtp.mockReset().mockResolvedValue({ error: null });
  hoisted.rpc.mockReset();
  hoisted.talkRow.current = { published_url: "https://www.youtube.com/watch?v=oldvideo123" };
});

describe("A1-M4: the checkout return survives a new login", () => {
  it("lets /me/plan with the purchase marker through, and nothing else on /me", () => {
    expect(newAccountLanding("/me/plan?purchased=1")).toBe("/me/plan?purchased=1");
    expect(newAccountLanding("/me/plan?purchased=1#x")).toBe("/me/plan?purchased=1");
    expect(newAccountLanding("/me/plan")).toBe("/onboarding");
    expect(newAccountLanding("/me/plan?purchased=0")).toBe("/onboarding");
    expect(newAccountLanding("/me/plan/other?purchased=1")).toBe("/onboarding");
    expect(newAccountLanding("/me?purchased=1")).toBe("/onboarding");
    expect(newAccountLanding("/pricing?x=1")).toBe("/pricing?x=1");
    expect(newAccountLanding("/find/events")).toBe("/onboarding");
  });
});

describe("A1-M5: a typed code ends a preview", () => {
  it("clears the preview cookie after a successful code", async () => {
    const form = new FormData(); form.set("email", "a@b.co"); form.set("code", "12345678");
    await expect(verifyLoginCode(form)).rejects.toThrow("NEXT_REDIRECT");
    const cleared = hoisted.setCookies.find(([n]) => n === PREVIEW_COOKIE);
    expect(cleared?.[1]).toBe("");
    expect((cleared?.[2] as { maxAge: number }).maxAge).toBe(0);
  });
  it("leaves it alone when the code is refused", async () => {
    hoisted.verifyOtp.mockResolvedValue({ error: { message: "bad" } });
    const form = new FormData(); form.set("email", "a@b.co"); form.set("code", "12345678");
    await expect(verifyLoginCode(form)).rejects.toThrow("NEXT_REDIRECT");
    expect(hoisted.setCookies.find(([n]) => n === PREVIEW_COOKIE)).toBeUndefined();
  });
});

describe("A1-M8: a failed talk read is not a missing talk", () => {
  it("currentTalk and listTalks throw TalkLoadError on a read error", async () => {
    hoisted.talksResult.current = { data: null, error: { message: "boom" } };
    await expect(currentTalk("u1")).rejects.toBeInstanceOf(TalkLoadError);
    await expect(listTalks("u1")).rejects.toMatchObject({ code: "TRY_AGAIN" });
  });
  it("still answers null and an empty list when there really is no talk", async () => {
    hoisted.talksResult.current = { data: null, error: null };
    expect(await currentTalk("u1")).toBeNull();
    hoisted.talksResult.current = { data: [], error: null };
    expect(await listTalks("u1")).toEqual([]);
  });
  it("the onboarding page ends on the retry screen when the profile read fails, never in a redirect", async () => {
    hoisted.talksResult.current = { data: null, error: null };
    hoisted.profileRead.current = { data: null, error: { message: "boom" } };
    const { default: OnboardingPage } = await import("@/app/onboarding/page");
    await expect(OnboardingPage({ searchParams: Promise.resolve({}) })).rejects.toBeInstanceOf(TalkLoadError);
    expect(hoisted.redirectTo.current).toBe("");
  });
});

describe("A1-M9: Today's upcoming deadlines", () => {
  const row = (id: string, d: string | null) => ({ id, events: d ? { application_deadline: d } : null });
  it("leaves out past dates before taking three, keeps today, and counts the overdue apart", () => {
    const rows = [row("a", "2026-11-01"), row("b", "2026-11-05"), row("c", "2026-12-01"), row("d", "2026-12-25"), row("e", "2026-12-28"), row("f", "2027-01-02"), row("g", "2027-02-01"), row("n", null)];
    const r = selectDeadlines(rows, "2026-12-25");
    expect(r.upcoming.map((x) => x.id)).toEqual(["d", "e", "f"]);
    expect(r.overdueCount).toBe(3);
  });
  it("a deadline with a time on the same day still counts as upcoming", () => {
    expect(selectDeadlines([row("t", "2026-12-25T09:00:00Z")], "2026-12-25").upcoming).toHaveLength(1);
  });
  it("the overdue line is calm and says what to do", () => {
    expect(overdueLine(0)).toBe("");
    expect(overdueLine(2)).toBe("2 applications have a deadline that has passed. Open them to update or park them.");
    expect(overdueLine(1)).toContain("1 application has a deadline that has passed.");
  });
});

describe("A2-M17: saved events that can still be acted on", () => {
  it("does not count a saved event that already has an application, an expired one or a past one", () => {
    const saved = [
      { event_id: "e1", events: { expired: false, event_date: "2027-05-01" } },
      { event_id: "e2", events: { expired: false, event_date: "2027-05-01" } },
      { event_id: "e3", events: { expired: true, event_date: null } },
      { event_id: "e4", events: { expired: false, event_date: "2026-01-01" } },
      { event_id: "e5", events: null },
    ];
    expect(actionableSavedEvents(saved, new Set(["e2"]), "2026-12-25")).toBe(2);
  });
  const base: JourneyInput = { path: "apply", stage: "apply", ideaCount: 1, ideaLocked: true, dossierChars: 900, trackedEvents: 1, applications: [{ status: "declined", eventName: "TEDxA" }], priorStages: 0, briefChars: 0, briefSaved: false, outlineFinal: false, scriptLocked: false, fitToTime: null, beatsMastered: 0, beatsTotal: 0, beatsDue: 0, eventDate: null, published: false, launchSteps: 0, launchTotal: 0, weekCompleted: 0, weekTarget: 3, weekPaused: false, lastActivityAt: null } as any;
  it("sends the member to the Event Finder when no saved event is left", () => {
    const a = nextBestAction({ ...base, savedEventsActionable: 0 });
    expect(a.href).toBe("/find/events");
    expect(a.reason).not.toMatch(/you saved/);
  });
  it("still starts from Saved events when one is left", () => {
    const a = nextBestAction({ ...base, savedEventsActionable: 2 });
    expect(a.href).toBe("/find/targets");
    expect(a.reason).toContain("you saved 2 events");
  });
  it("without the new field the old combined count is used", () => {
    expect(nextBestAction(base).href).toBe("/find/targets");
  });
});

describe("A1-L1: saving the edited published answers updates the talk", () => {
  const q = { expertise: "patient safety in surgery", city: "Pune", countryCode: "IN", targetMonth: null, publishedUrl: "https://www.youtube.com/watch?v=newvideo123" };
  it("calls set_publication when the talk already has another link", async () => {
    hoisted.rpc.mockImplementation(async (name: string) => (name === "start_onboarding_talk" ? { data: "talk-1", error: null } : { data: {}, error: null }));
    const r = await startTalk("published", q);
    expect(r).toMatchObject({ ok: true });
    const names = hoisted.rpc.mock.calls.map((c) => c[0]);
    expect(names).toEqual(["start_onboarding_talk", "set_publication"]);
    expect(hoisted.rpc.mock.calls[1][1]).toMatchObject({ p_talk: "talk-1", p_state: "published" });
    expect(hoisted.profileUpdate).toHaveBeenCalled();
  });
  it("does not touch the publication when the link is unchanged", async () => {
    hoisted.rpc.mockImplementation(async () => ({ data: "talk-1", error: null }));
    hoisted.talkRow.current = { published_url: "https://www.youtube.com/watch?v=newvideo123" };
    await startTalk("published", q);
    expect(hoisted.rpc.mock.calls.map((c) => c[0])).toEqual(["start_onboarding_talk"]);
  });
  it("the Back link on the published expectations screen opens the answers step", () => {
    const page = read("app/onboarding/page.tsx");
    expect(page).toContain('"/onboarding?step=answers"');
    expect(page).toContain('sp.step === "answers"');
  });
});

describe("A1-L3: the three starting paths use the strong border", () => {
  it("uses --border-strong and not the subtle border on the path buttons", () => {
    const src = read("components/onboarding/Steps.tsx");
    const line = src.split("\n").find((l) => l.includes("flex min-h-[120px] flex-col"))!;
    expect(line).toContain("border-[var(--border-strong)]");
    expect(line).not.toContain("border-[var(--border-subtle)]");
    expect(line).toContain("focus-visible:outline-[var(--focus)]");
  });
});

describe("A1-M16: the skip link is fully visible on focus", () => {
  const css = read("app/styles/globals.css");
  const rule = css.slice(css.indexOf(".sr-only.skip-link:focus"), css.indexOf("/* Touch screens"));
  it("resets position, size, clip and overflow in an unlayered rule", () => {
    for (const part of ["position: fixed", "width: auto", "height: auto", "overflow: visible", "clip: auto", "clip-path: none", "min-height: 44px", "z-index: 100"]) expect(rule).toContain(part);
  });
  it("the shell link carries the class, and other sr-only text keeps the hiding rule", () => {
    expect(read("components/AppShell.tsx")).toContain('className="sr-only skip-link"');
    expect(css).toContain(".sr-only { position: absolute; width: 1px;");
  });
});
