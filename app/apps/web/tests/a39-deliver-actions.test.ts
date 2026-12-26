import { beforeEach, describe, expect, it, vi } from "vitest";
import { saveRun } from "@/app/(app)/deliver/actions";

// A39 A2-M18: a run is saved for the script version that was on the timer when it began.

const mocks = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/analytics/server", () => ({ trackLater: vi.fn() }));
vi.mock("@/lib/ai/server", () => ({ runActionForUser: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({
  currentUser: async () => ({ id: "member", email: "member@example.com" }),
  supabaseServer: async () => ({ from: mocks.from, rpc: mocks.rpc }),
}));

function table(data: unknown) {
  const t: Record<string, any> = {};
  for (const m of ["select", "eq", "limit"]) t[m] = vi.fn(() => t);
  t.maybeSingle = vi.fn(async () => ({ data, error: null }));
  return t;
}
function tables(rows: Record<string, unknown>) { mocks.from.mockImplementation((name: string) => table(rows[name] ?? null)); }

beforeEach(() => { vi.resetAllMocks(); });

describe("A2-M18 saveRun", () => {
  it("sends the version of the timer to the five-parameter save", async () => {
    mocks.rpc.mockResolvedValue({ data: { id: "run1" }, error: null });
    tables({ talks: { measured_wpm: 140, slot_minutes: 10 }, scripts: { locked_version_id: "v2" } });
    const r = await saveRun("talk", 412, 6, "v2");
    expect(mocks.rpc).toHaveBeenCalledWith("save_timed_run", { p_talk: "talk", p_duration_s: 412, p_beat_reached: 6, p_mode: "timer", p_script_version: "v2" });
    expect(r).toMatchObject({ ok: true, data: { id: "run1", note: null } });
  });

  it("sends null when there is no locked script", async () => {
    mocks.rpc.mockResolvedValue({ data: { id: "run1" }, error: null });
    tables({ talks: { measured_wpm: null, slot_minutes: 10 } });
    await saveRun("talk", 100, null, null);
    expect(mocks.rpc.mock.calls[0][1]).toMatchObject({ p_script_version: null });
  });

  it("says so in plain words when the script was replaced meanwhile, and the run stays with the old version", async () => {
    mocks.rpc.mockResolvedValue({ data: { id: "run1" }, error: null });
    tables({ talks: { measured_wpm: null, slot_minutes: 10 }, scripts: { locked_version_id: "v3" }, script_versions: { version: 2 } });
    const r = await saveRun("talk", 412, 6, "v2");
    expect(r).toMatchObject({ ok: true, data: { note: "Saved for version 2, the one you practiced. Your script has since changed, so practice the new one too." } });
  });

  it("maps VERSION_NOT_FOUND to words and keeps the code", async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { message: "VERSION_NOT_FOUND" } });
    const r = await saveRun("talk", 412, 6, "gone");
    expect(r).toMatchObject({ ok: false, code: "VERSION_NOT_FOUND" });
    expect((r as { message: string }).message).toContain("not saved");
  });
});
