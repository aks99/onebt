import { beforeEach, describe, expect, it, vi } from "vitest";

// Changing the starting point after the first Continue: what startTalk asks the database for, and what it says back.

const mocks = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ currentUser: async () => ({ id: "u1", email: "u1@example.com", created_at: "2026-12-01T00:00:00Z" }), supabaseServer: async () => ({ from: mocks.from, rpc: mocks.rpc }) }));
vi.mock("@/lib/analytics/server", () => ({ track: vi.fn(), trackLater: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error(`REDIRECT ${to}`); } }));

import { startTalk } from "@/app/onboarding/actions";
import { PATH_CHANGE_MESSAGE } from "@/lib/onboarding/steps";

function query(data: unknown) {
  const result = { data, error: null };
  const q: Record<string, any> = { then: (ok: (v: typeof result) => unknown) => Promise.resolve(result).then(ok) };
  for (const m of ["select", "eq", "update"]) q[m] = vi.fn(() => q);
  q.maybeSingle = vi.fn(async () => result);
  return q;
}
const answers = { expertise: "patient safety in surgery", city: "Pune", countryCode: "IN", targetMonth: null, eventName: "TEDxPune", eventDate: "2027-03-01", slotMinutes: 12, publishedUrl: "https://youtu.be/abcDEF12345" };

beforeEach(() => { vi.resetAllMocks(); mocks.from.mockImplementation(() => query({ user_id: "u1" })); });

describe("startTalk after the first Continue", () => {
  it("answers a refused path change kindly, saying the other answers were saved", async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { message: "PATH_CHANGE_NOT_ALLOWED" } });
    const r = await startTalk("invited", answers);
    expect(r).toEqual({ ok: false, code: "PATH_CHANGE_NOT_ALLOWED", message: PATH_CHANGE_MESSAGE });
    expect(PATH_CHANGE_MESSAGE).toMatch(/other answers were saved/);
    // The profile answers were written before the database was asked about the path.
    expect(mocks.from).toHaveBeenCalledWith("profiles");
  });
  it("sends only the fields of the chosen path, so a left path cannot leak into the new one", async () => {
    mocks.rpc.mockResolvedValue({ data: "talk-1", error: null });
    await startTalk("apply", answers);
    expect(mocks.rpc).toHaveBeenCalledWith("start_onboarding_talk", { p_path: "apply", p_slot: null, p_event_date: null, p_event_name: null, p_url: null });
    mocks.rpc.mockClear();
    await startTalk("invited", answers);
    expect(mocks.rpc).toHaveBeenCalledWith("start_onboarding_talk", { p_path: "invited", p_slot: 12, p_event_date: "2027-03-01", p_event_name: "TEDxPune", p_url: null });
  });
  it("a same-path save still goes to the database and reports the talk", async () => {
    mocks.rpc.mockResolvedValue({ data: "talk-1", error: null });
    expect(await startTalk("apply", { ...answers, city: "Mumbai" })).toEqual({ ok: true, data: { talkId: "talk-1" } });
    expect(mocks.rpc).toHaveBeenCalledOnce();
  });
});
