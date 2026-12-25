import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { activatePrompt } from "@/app/(app)/admin/actions";
import { moveStatus } from "@/app/(app)/find/applications/actions";
import { GET as runReminders } from "@/app/api/cron/reminders/route";
import { POST as captureEmail } from "@/app/api/public/email-capture/route";
import { startTalk } from "@/app/onboarding/actions";
import { runImport } from "@/lib/catalogue/import";
import { loadFinder } from "@/lib/catalogue/load";
import { promptRuntime } from "@/lib/admin/promptRuntime";
import { realAiDeps } from "@/lib/ai/deps";
import { fieldsForEvent } from "@/lib/pipeline/formMapper";

vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs")>();
  const candidates: Record<string, string> = {
    "/actions/outline/v2-good.md": "Rewritten: {{idea_brief}} {{word_budget}}",
    "/actions/outline/v2-new-input.md": "{{idea_brief}} {{audience_age}}",
    "/actions/script_section/v2-no-outline.md": "Write {{section_id}}\nPrior sections: {{prior_text}}",
  };
  return { ...fs, readFileSync: (file: Parameters<typeof fs.readFileSync>[0], encoding?: BufferEncoding) => {
    const found = Object.keys(candidates).find((path) => String(file).endsWith(path));
    return found ? candidates[found] : fs.readFileSync(file, encoding);
  } };
});
const mocked = vi.hoisted(() => ({
  from: vi.fn(),
  rpc: vi.fn(),
  visitorUnderLimit: vi.fn(),
  cronAuthorized: vi.fn(),
  trackLater: vi.fn(),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/analytics/server", () => ({ trackLater: mocked.trackLater }));
vi.mock("@/lib/supabase/server", () => ({
  currentUser: async () => ({ id: "member-1" }),
  supabaseServer: async () => ({ from: mocked.from, rpc: mocked.rpc }),
}));
vi.mock("@/lib/supabase/admin", () => ({ supabaseAdmin: () => ({ from: mocked.from, rpc: mocked.rpc }) }));
vi.mock("@/lib/ai/server", () => ({}));
vi.mock("@/lib/roles", () => ({ assertAdmin: async () => ({ userId: "admin-1" }) }));
vi.mock("@/lib/security/cron", () => ({ cronAuthorized: mocked.cronAuthorized }));
vi.mock("@/lib/security/rateLimit", () => ({
  LIMITS: { emailCapturePerAddress: 4, emailCaptureAll: 100 },
  visitorUnderLimit: mocked.visitorUnderLimit,
}));

function query(data: unknown, count?: number) {
  const result = { data, count, error: null };
  const builder = {
    select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), neq: vi.fn().mockReturnThis(),
    in: vi.fn().mockReturnThis(), gt: vi.fn().mockReturnThis(), lte: vi.fn().mockReturnThis(),
    not: vi.fn().mockReturnThis(), is: vi.fn().mockReturnThis(), or: vi.fn().mockReturnThis(),
    order: vi.fn().mockReturnThis(), limit: vi.fn().mockReturnThis(),
    update: vi.fn().mockReturnThis(), insert: vi.fn().mockReturnThis(),
    single: vi.fn().mockResolvedValue(result), maybeSingle: vi.fn().mockResolvedValue(result),
    then: (resolve: (value: typeof result) => unknown) => Promise.resolve(result).then(resolve),
  };
  return builder;
}

beforeEach(() => {
  vi.resetAllMocks();
  mocked.rpc.mockResolvedValue({ data: null, error: null });
  mocked.visitorUnderLimit.mockResolvedValue(true);
  mocked.cronAuthorized.mockReturnValue(true);
});

describe("Batch A server entry points", () => {
  it("BUG-1 sends a confirmed application through the owned transition and tracks the database count", async () => {
    const load = query({ id: "app-1", status: "ready", readiness_passed: true });
    const drafts = query(null, 0);
    mocked.from.mockReturnValueOnce(load).mockReturnValueOnce(drafts);
    mocked.rpc.mockResolvedValue({ data: { id: "app-1", counts_toward_100: true }, error: null });
    expect(await moveStatus("app-1", "applied", { confirmed: true, appliedAt: "2026-12-01" })).toMatchObject({ ok: true });
    expect(mocked.rpc).toHaveBeenCalledWith("mark_application_applied", {
      p_application: "app-1", p_expected_status: "ready", p_applied_at: "2026-12-01",
    });
    expect(load.update).not.toHaveBeenCalled();
    expect(mocked.trackLater).toHaveBeenCalledWith("application_sent", "member-1", { counts_toward_100: true });
  });

  it("BUG-2 Spark reads only the ranked preview and never queries the catalogue", async () => {
    const preview = ["event-3", "event-1"].map((id) => ({ id, name: id, application_status: "open", application_deadline: null, theme_history: [] }));
    mocked.from.mockImplementation(() => query(null));
    mocked.rpc.mockImplementation(async (name: string) => ({ data: name === "spark_event_preview" ? preview : false, error: null }));

    const result = await loadFinder("member-1", null, {});
    const tables = mocked.from.mock.calls.map(([table]) => table);
    for (const table of ["events", "catalogue_events", "event_topics"]) expect(tables).not.toContain(table);
    expect(result.hasMemberAccess).toBe(false);
    expect(result.events.map((event) => event.id)).toEqual(["event-3", "event-1"]);
    expect(result.apply.map((match) => match.eventId)).toEqual(["event-3", "event-1"]);
    expect(result.apply.every((match) => match.daysToDeadline === null && match.why.length === 0)).toBe(true);
  });

  it("BUG-2 members keep the full projection, ranking and filters", async () => {
    const events = query([
      { id: "soon", name: "Soon", application_status: "open", application_deadline: "2026-12-30", theme_history: [], curator_verified: true, expired: false },
      { id: "later", name: "Later", application_status: "open", application_deadline: "2027-03-01", theme_history: [], curator_verified: true, expired: false },
      { id: "passed", name: "Passed", application_status: "open", application_deadline: "2026-12-01", theme_history: [], curator_verified: true, expired: false },
    ]);
    mocked.from.mockImplementation((table: string) => table === "catalogue_events" ? events : query(null));
    mocked.rpc.mockImplementation(async (name: string) => ({ data: name === "has_full_catalogue_access", error: null }));
    const result = await loadFinder("member-1", null, { deadlineWithin: 14 }, new Date("2026-12-23T00:00:00Z"));
    expect(mocked.rpc).not.toHaveBeenCalledWith("spark_event_preview");
    expect(result.apply.map((match) => match.eventId)).toEqual(["soon"]);
    // A2-M24: the deadline filter applies to the Not open yet list too, and a deadline that has passed is not within 14 days.
    expect(result.watch.map((match) => match.eventId)).toEqual([]);
  });

  it("BUG-2 retains a member's saved custom answers without the catalogue form definition", () => {
    const fields = fieldsForEvent(null, { bio: "Bio already saved", community_impact: "A custom answer" });
    expect(fields.filter((field) => field.key === "bio")).toHaveLength(1);
    expect(fields).toContainEqual({ key: "community_impact", label: "community impact" });
  });

  it.each([
    { kind: "csv_upload", sourceId: null, source: "csv_upload" },
    { kind: "google_sheet", sourceId: "sheet-1", source: "google_sheet" },
  ] as const)("BUG-8 writes $kind provenance and only requests expiry for a sheet", async ({ kind, sourceId, source }) => {
    const events = query([]);
    const run = query({ id: "run-1" });
    mocked.from.mockImplementation((table: string) => table === "events" ? events : table === "crawler_runs" ? run : query(null));
    mocked.rpc.mockImplementation(async (name: string) => ({ data: name === "begin_sheet_event_snapshot" ? true : null, error: null }));
    const db = { from: mocked.from, rpc: mocked.rpc } as unknown as SupabaseClient;
    const input = { events: { headers: ["TEDx Event ID", "Name", "Start Date", "City", "Country"], rows: [{ "TEDx Event ID": "x-1", Name: "TEDx Test", "Start Date": "2027-02-15", City: "Lisbon", Country: "PT" }] }, calls: null, organizers: null };

    await runImport(db, input, { kind, sourceId, label: "test", actorId: null });

    expect(events.insert).toHaveBeenCalledWith(expect.objectContaining({ source, crawler_run_id: "run-1", import_source_id: sourceId }));
    const expiry = mocked.rpc.mock.calls.filter(([name]) => name === "expire_events_missing");
    expect(expiry).toEqual(sourceId ? [["expire_events_missing", { p_run: "run-1", p_source: sourceId, p_present_keys: ["x-1"] }]] : []);
  });

  it("BUG-8 stops a superseded sheet run before it writes or expires anything", async () => {
    const events = query([]);
    mocked.from.mockImplementation((table: string) => table === "events" ? events : query({ id: "run-1" }));
    mocked.rpc.mockImplementation(async (name: string) => ({ data: name === "begin_sheet_event_snapshot" ? false : null, error: null }));
    const db = { from: mocked.from, rpc: mocked.rpc } as unknown as SupabaseClient;
    const input = { events: { headers: ["TEDx Event ID", "Name", "Start Date", "City", "Country"], rows: [{ "TEDx Event ID": "x-1", Name: "TEDx Test", "Start Date": "2027-02-15", City: "Lisbon", Country: "PT" }] }, calls: null, organizers: null };
    await expect(runImport(db, input, { kind: "google_sheet", sourceId: "sheet-1", label: "test", actorId: null })).rejects.toThrow("superseded");
    expect(events.insert).not.toHaveBeenCalled();
    expect(events.update).not.toHaveBeenCalled();
    expect(mocked.rpc).not.toHaveBeenCalledWith("expire_events_missing", expect.anything());
  });

  it("BUG-18 promotes applications before sending deadline reminders", async () => {
    mocked.rpc.mockResolvedValueOnce({ data: 3, error: null }).mockResolvedValueOnce({ data: [], error: null });
    mocked.from.mockImplementation(() => query(null));
    const response = await runReminders(new Request("https://example.org/api/cron/reminders"));
    expect(mocked.rpc).toHaveBeenNthCalledWith(1, "mark_follow_ups_due");
    expect(mocked.rpc).toHaveBeenNthCalledWith(2, "deadline_reminders_due");
    expect(await response.json()).toMatchObject({ followUpsPromoted: 3 });
  });

  it("BUG-18 surfaces promotion errors", async () => {
    mocked.rpc.mockResolvedValueOnce({ data: null, error: { message: "promotion failed" } });
    const response = await runReminders(new Request("https://example.org/api/cron/reminders"));
    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({ error: "mark_follow_ups_due: promotion failed" });
    // The failed step ends nothing: the deadline reminders still ran (recs-e-cron-isolation covers the rest).
    expect(mocked.rpc).toHaveBeenCalledWith("deadline_reminders_due");
  });

  it("BUG-25 checks that a candidate was deployed before asking the database to activate it", async () => {
    expect(await activatePrompt("outline", "missing-version")).toMatchObject({ ok: false, code: "PROMPT_NOT_DEPLOYED" });
    expect(mocked.rpc).not.toHaveBeenCalled();
    mocked.rpc.mockResolvedValue({ data: null, error: { message: "PROMPT_EVAL_REQUIRED" } });
    expect(await activatePrompt("outline", "v1")).toMatchObject({ ok: false, code: "PROMPT_EVAL_REQUIRED" });
    expect(mocked.rpc).toHaveBeenCalledWith("admin_activate_prompt", { p_action: "outline", p_version: "v1", p_actor: "admin-1" });
  });

  it("BUG-25 refuses a candidate the production renderer would fall back from", async () => {
    for (const [action, version, why] of [["outline", "v2-new-input", "audience_age"], ["script_section", "v2-no-outline", "layout"]])
      expect(await activatePrompt(action, version)).toMatchObject({ ok: false, code: "PROMPT_INPUTS_CHANGED", message: expect.stringContaining(why) });
    expect(mocked.rpc).not.toHaveBeenCalled();
    expect(await activatePrompt("outline", "v2-good")).toMatchObject({ ok: true });
  });

  it("BUG-25 the console shows the version that runs and why an active one does not", () => {
    const row = (action_key: string, version: string, eval_pass_rate: number | null = 100) => ({ action_key, version, active: true, eval_pass_rate });
    const runtime = promptRuntime([row("outline", "v2-good"), row("script_section", "v2-no-outline"), row("linter", "v9"), row("factcheck", "v1", 90)]);
    expect(runtime.outline).toEqual({ version: "v2-good", active: "v2-good", problem: null });
    expect(runtime.script_section).toMatchObject({ version: "v1", active: "v2-no-outline", problem: expect.stringContaining("layout") });
    expect(runtime.linter).toMatchObject({ version: "v1", active: "v9", problem: expect.stringContaining("missing") });
    expect(runtime.factcheck.problem).toContain("evaluation");
    expect(runtime.idea_scorecard).toEqual({ version: "v1", active: "v1", problem: null });
  });

  it("BUG-14 the ledger adapters raise database errors instead of dropping them", async () => {
    mocked.rpc.mockResolvedValue({ data: null, error: { message: "ledger down" } });
    const deps = realAiDeps();
    const call = { id: "call-1", userId: "member-1", actionKey: "outline", model: "m", promptVersion: "outline.v1", inputTokens: 1, outputTokens: 2, cacheReadTokens: 0, costUsd: 0, latencyMs: 5, creditsCharged: 20, status: "ok", creditsLedgerId: 1 };
    await expect(deps.finishUsage({ userId: "member-1", ledgerId: 1, call, cacheKey: null, result: null })).rejects.toThrow("ledger down");
    await expect(deps.releaseUsage(1, "note")).rejects.toThrow("ledger down");
    expect(mocked.rpc).toHaveBeenCalledWith("finish_ai_call", expect.objectContaining({ p_user: "member-1", p_ledger_id: 1, p_cache_key: null, p_result: null, p_call: expect.objectContaining({ id: "call-1", action_key: "outline", credits_charged: 20 }) }));
    expect(mocked.rpc).toHaveBeenCalledWith("release_ai_usage", { p_ledger_id: 1, p_note: "note" });
  });

  it("BUG-26 and NEW-4 create the Talk Record only through the validated onboarding transition", async () => {
    mocked.from.mockImplementation(() => query({ user_id: "member-1" }));
    mocked.rpc.mockResolvedValue({ data: "talk-1", error: null });
    const answers = { expertise: "Organizational design", city: "Lisbon", countryCode: "PT", targetMonth: null, eventName: " TEDx Lisbon ", eventDate: "2027-03-01", slotMinutes: 10 };
    expect(await startTalk("invited", answers)).toMatchObject({ ok: true, data: { talkId: "talk-1" } });
    // The database trims the name and writes it to the talk and the acceptance (recheck_pass_2a.sql).
    expect(mocked.rpc).toHaveBeenCalledExactlyOnceWith("start_onboarding_talk", {
      p_path: "invited", p_slot: 10, p_event_date: "2027-03-01", p_event_name: " TEDx Lisbon ", p_url: null,
    });
    expect(mocked.from.mock.calls.map(([table]) => table)).toEqual(["profiles"]);
    mocked.rpc.mockResolvedValue({ data: null, error: { message: "connection lost" } });
    expect(await startTalk("invited", answers)).toMatchObject({ ok: false, code: "SAVE_FAILED" });
  });

  const emailRequest = (body: unknown) => new Request("https://example.org/api/public/email-capture", {
    method: "POST", body: JSON.stringify(body),
  });
  it("BUG-28 validates source and consent and rate limits before writing", async () => {
    const payload = { email: " Visitor@Example.org ", source: "open_calls", consentText: "Send the weekly list." };
    expect((await captureEmail(emailRequest({ ...payload, consentText: " " }))).status).toBe(400);
    expect((await captureEmail(emailRequest({ ...payload, source: "unknown" }))).status).toBe(400);
    expect(mocked.visitorUnderLimit).not.toHaveBeenCalled();
    mocked.visitorUnderLimit.mockResolvedValueOnce(false);
    expect((await captureEmail(emailRequest(payload))).status).toBe(429);
    expect(mocked.from).not.toHaveBeenCalled();

    const captures = query(null);
    mocked.from.mockReturnValueOnce(captures);
    expect((await captureEmail(emailRequest(payload))).status).toBe(200);
    expect(mocked.from).toHaveBeenCalledWith("email_captures");
    expect(captures.insert).toHaveBeenCalledWith({ email: "visitor@example.org", source: "open_calls", consent_text: "Send the weekly list." });
  });
});
