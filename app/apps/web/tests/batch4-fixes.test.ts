import { createElement, isValidElement } from "react";
// @ts-expect-error -- @types/react-dom is not installed in workspace devDependencies
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { isDeferredRoute } from "@/lib/routes/deferred";
import { createGateCheckoutLock } from "@/components/Gate";
import { drillQueue, scoreTyped, type BeatRow } from "@/lib/deliver/rules";
import { when, whenTime } from "@/components/admin/ui";

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  from: vi.fn(),
  currentUser: vi.fn(),
  supabaseAdmin: vi.fn(),
  createPortalSession: vi.fn(),
  reportError: vi.fn(),
  notFound: vi.fn(() => { throw new Error("NEXT_NOT_FOUND"); }),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
  notFound: mocks.notFound,
}));
vi.mock("@/lib/supabase/server", () => ({
  currentUser: mocks.currentUser,
  supabaseServer: async () => ({ rpc: mocks.rpc, from: mocks.from }),
}));
vi.mock("@/lib/supabase/admin", () => ({
  supabaseAdmin: mocks.supabaseAdmin,
}));
vi.mock("@/lib/billing/checkout", () => ({
  createPortalSession: mocks.createPortalSession,
}));
vi.mock("@/lib/errors/report", () => ({
  reportError: mocks.reportError,
}));
vi.mock("@/lib/phase2b-server", () => ({
  cohortRows: async () => [],
}));
vi.mock("@/app/(app)/admin/actions", () => ({
  grantExtension: vi.fn(),
  setPlan: vi.fn(),
  setRole: vi.fn(),
  activatePrompt: vi.fn(),
  setFlag: vi.fn(),
}));
vi.mock("@/app/(app)/deliver/actions", () => ({
  drillResult: vi.fn(),
  logDrillBlock: vi.fn(),
}));

import AdminHome from "@/app/(app)/admin/page";
import AiPage from "@/app/(app)/admin/ai/page";
import AuditPage from "@/app/(app)/admin/audit/page";
import BillingPage from "@/app/(app)/admin/billing/page";
import MembersPage from "@/app/(app)/admin/members/page";
import ReportsPage from "@/app/(app)/admin/reports/page";
import LaterPage from "@/app/(app)/[...later]/page";
import { POST as portalPost } from "@/app/api/billing/portal/route";
import { DrillRunner } from "@/components/deliver/DrillRunner";
import { MembersTable, type MemberRow } from "@/components/admin/MembersTable";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

function makeMember(overrides: Partial<MemberRow> & { user_id: string; email: string }): MemberRow {
  return {
    display_name: overrides.user_id,
    role: "member",
    access: "active",
    plan: "spark",
    billing_period: null,
    founding_price: false,
    trial_ends_at: null,
    plan_ends_at: null,
    extension_active: false,
    region: "US",
    stage: "position",
    path: "apply",
    ideas_locked: 0,
    prior_stages: 0,
    applications_sent: 0,
    ready_applications: 0,
    credits_this_month: 0,
    last_activity_at: null,
    created_at: "2026-12-01T00:00:00Z",
    ...overrides,
  };
}

function makeBeatRow(order: number, due: boolean): BeatRow {
  return {
    id: `b${order}`,
    order,
    section_id: "s1",
    text: `Beat ${order} text here now.`,
    first_words: `Beat ${order} text`,
    purpose: "idea",
    target_seconds: 30,
    stage_note: null,
    state: due ? "learning" : "known",
    next_review_at: due ? "2026-12-24" : "2026-12-30",
    interval_days: due ? 1 : 7,
    hits: 2,
    misses: 0,
    due,
  };
}

beforeEach(() => {
  vi.stubGlobal("React", { createElement });
  vi.clearAllMocks();
  mocks.rpc.mockResolvedValue({ data: null, error: null });
  mocks.currentUser.mockResolvedValue({ id: "user-1" });
});

describe("Batch 4 fixes (#5, #44, #49, #81)", () => {
  it("#5 MembersTable keys detail card and Role/Plan/Extension forms by member.user_id", () => {
    const src = read("components/admin/MembersTable.tsx");
    expect(src).toContain("<Card key={member.user_id}");
    expect(src).toContain("<form key={`role-${member.user_id}`}");
    expect(src).toContain("<form key={`plan-${member.user_id}`}");
    expect(src).toContain("<form key={`extension-${member.user_id}`}");
    expect(src).toContain("useEffect(() => { setMsg(null); }, [selected]);");

    const a = makeMember({ user_id: "u-a", email: "a@example.com", role: "admin", plan: "founding", billing_period: "twelve_month", founding_price: true, plan_ends_at: "2027-01-01T00:00:00Z" });
    const b = makeMember({ user_id: "u-b", email: "b@example.com", role: "coach", plan: "regular", billing_period: "monthly", founding_price: false, plan_ends_at: null });
    const htmlB = renderToStaticMarkup(createElement(MembersTable, { rows: [a, b], query: "", selected: "u-b", timeline: [], allowances: {}, nowIso: "2026-12-24T12:00:00Z" }));
    expect(htmlB).toContain('<option selected="">coach</option>');
    expect(htmlB).toContain('value="regular" selected=""');
    expect(htmlB).toContain('value="monthly" selected=""');
  });

  it("#44 admin server pages render AdminError instead of zero metrics when RPCs fail", async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { message: "boom" } });
    const pages: [string, () => Promise<unknown>][] = [
      ["/admin", () => AdminHome()],
      ["/admin/ai", () => AiPage()],
      ["/admin/audit", () => AuditPage()],
      ["/admin/billing", () => BillingPage()],
      ["/admin/members", () => MembersPage({ searchParams: Promise.resolve({}) })],
      ["/admin/reports", () => ReportsPage()],
    ];
    for (const [route, render] of pages) {
      const el = await render();
      expect(isValidElement<{ title?: string }>(el), route).toBe(true);
      expect((el as { props: { title?: string } }).props.title, route).toMatch(/^Could not load /);
    }
    expect(mocks.reportError).toHaveBeenCalledTimes(pages.length);
  });

  it("#44 /admin/members rejects malformed ?u= UUID without calling detail RPCs", async () => {
    mocks.rpc.mockResolvedValueOnce({ data: [makeMember({ user_id: "00000000-0000-0000-0000-000000000001", email: "ok@example.com" })], error: null });
    const el = await MembersPage({ searchParams: Promise.resolve({ u: "not-a-uuid" }) });
    expect(isValidElement<{ detailError?: string | null }>(el)).toBe(true);
    expect((el as { props: { detailError?: string | null } }).props.detailError).toBe("That member ID is not valid.");
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
  });

  it("#49 admin and client date formatters are deterministic UTC and MembersTable avoids render-time new Date()", () => {
    expect(when("2026-12-23T23:30:00Z")).toBe("23 Dec 2026");
    expect(when("2026-12-24T00:15:00Z")).toBe("24 Dec 2026");
    expect(whenTime("2026-12-23T23:30:00Z")).toBe("23 Dec, 23:30 UTC");
    expect(when("not-a-date")).toBe("");
    expect(whenTime(null)).toBe("");

    expect(read("components/admin/ui.tsx")).toContain('timeZone: "UTC"');
    expect(read("components/admin/MembersTable.tsx")).not.toContain("new Date()");
    expect(read("components/write/OutlineEditor.tsx")).toContain("readableDateTime(v.created_at)");
    expect(read("components/deliver/TimerScreen.tsx")).toContain('timeZone: "UTC"');
    expect(read("components/amplify/Launch.tsx")).toContain('timeZone: "UTC"');
  });

  it("#81 MembersTable enables sticky first column with solid background and mobile Open link", () => {
    const html = renderToStaticMarkup(createElement(MembersTable, {
      rows: [makeMember({ user_id: "u1", email: "m@example.com", display_name: "Member One" })],
      query: "",
      selected: null,
      timeline: [],
      allowances: {},
      nowIso: "2026-12-24T12:00:00Z",
    }));
    expect(html).toContain("sticky left-0 z-10 bg-[var(--surface-2)]");
    expect(html).toContain("sticky left-0 z-[1] bg-[var(--surface)]");
    expect(html).toContain("md:hidden");
    expect(html).toContain("overflow-x-auto");
  });
});

describe("Cross-batch regression suite", () => {
  it("#16 [...later] renders deferred placeholder only for exact deferred paths and 404s otherwise", async () => {
    expect(isDeferredRoute(["deliver", "prompter"])).toBe(true);
    expect(isDeferredRoute(["deliver", "nested", "prompter"])).toBe(false);
    expect(isDeferredRoute(["foo", "bar"])).toBe(false);

    const ok = await LaterPage({ params: Promise.resolve({ later: ["deliver", "prompter"] }) });
    expect(isValidElement(ok)).toBe(true);
    expect(mocks.notFound).not.toHaveBeenCalled();

    await expect(LaterPage({ params: Promise.resolve({ later: ["deliver", "nested", "prompter"] }) })).rejects.toThrow("NEXT_NOT_FOUND");
    expect(mocks.notFound).toHaveBeenCalledOnce();
  });

  it("#18 /api/billing/portal returns clean JSON 500 when Stripe throws", async () => {
    mocks.supabaseAdmin.mockReturnValue({
      from: () => ({
        select: () => ({
          eq: () => ({
            order: async () => ({ data: [{ stripe_customer_id: "cus_123", status: "active" }] }),
          }),
        }),
      }),
    });
    mocks.createPortalSession.mockRejectedValueOnce(new Error("stripe down"));
    const res = await portalPost(new Request("https://onebigtalk.com/api/billing/portal", { method: "POST" }));
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "PORTAL_FAILED", message: "Could not open billing settings. Please try again." });
  });

  it("#40 BriefForm guards blur autosave against Save brief race", () => {
    const src = read("components/write/BriefForm.tsx");
    expect(src).toContain("saveSeq");
    expect(src).toContain("inflightDraft");
    expect(src).toContain("drainDrafts");
    expect(src).toContain("saveFinalBrief");
  });

  it("#45 drillQueue and DrillRunner show honest empty state for ?due=1 when nothing is due", () => {
    const rows = [makeBeatRow(1, false), makeBeatRow(2, false)];
    expect(drillQueue(rows, true)).toEqual([]);
    const html = renderToStaticMarkup(createElement(DrillRunner, { kind: "read_cover_recite", rows, onlyDue: true, sample: false, talkId: "t1" }));
    expect(html).toContain("Nothing is due right now.");
    expect(html).toContain("Run all beats");
  });

  it("#46 scoreTyped handles accented Latin (NFC/NFD) and non-Latin Unicode scripts", () => {
    expect(scoreTyped(["café", "résumé", "naïve"], "café résumé naïve".normalize("NFD"))).toEqual({ correct: 3, total: 3, hit: true });
    expect(scoreTyped(["идея", "сцена"], "Идея! сцена.")).toEqual({ correct: 2, total: 2, hit: true });
    expect(scoreTyped(["想法", "舞台"], "想法 舞台")).toEqual({ correct: 2, total: 2, hit: true });
    expect(scoreTyped(["الفكرة", "المسرح"], "الفكرة المسرح")).toEqual({ correct: 2, total: 2, hit: true });
  });

  it("#47 press-kit selects real ideas columns and never references removed ones", () => {
    const src = read("app/(app)/amplify/press-kit/page.tsx");
    expect(src).toContain("title_working, throughline, belief_challenged");
    expect(src).not.toContain("idea?.one_sentence");
    expect(src).not.toContain("idea?.statement");
  });

  it("#48 PracticeTimer ignores Spacebar when focus is on interactive controls", () => {
    const src = read("../../packages/ui/src/deliver.tsx");
    expect(src).toContain('if (e.code === "Space")');
    expect(src).toContain('closest("button, a, input, textarea, select, [contenteditable]")');
  });

  it("#12 Gate checkout double-click lock prevents concurrent starts", () => {
    const lock = createGateCheckoutLock();
    expect(lock.tryAcquire()).toBe(true);
    expect(lock.tryAcquire()).toBe(false);
    lock.release();
    expect(lock.tryAcquire()).toBe(true);
  });
});
