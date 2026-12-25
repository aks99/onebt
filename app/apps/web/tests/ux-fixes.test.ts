import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fingerprint, mergeServerFields } from "@/lib/ui/serverState";
import { COUNTRIES, countryName } from "@/lib/onboarding/countries";
import { validateThreeQuestions } from "@/lib/onboarding/validate";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

// UX audit of 23 Dec 2026. These guard the fixes that are easy to undo by accident.

describe("editors follow the server (lib/ui/serverState)", () => {
  it("takes the server value only for fields the server changed", () => {
    const prev = { bio: "", idea: "old idea", why: "mine" };
    const next = { bio: "From the Pitch Pack", idea: "old idea", why: "mine" };
    const local = { bio: "", idea: "old idea, still typing", why: "mine" };
    expect(mergeServerFields(local, prev, next)).toEqual({ bio: "From the Pitch Pack", idea: "old idea, still typing", why: "mine" });
  });
  it("a field the server cleared is cleared, and a new field appears", () => {
    expect(mergeServerFields({ a: "x" }, { a: "x" }, { b: "new" })).toEqual({ a: "", b: "new" });
  });
  it("nothing changes when the server sent the same content again", () => {
    const local = { a: "typing" };
    expect(mergeServerFields(local, { a: "saved" }, { a: "saved" })).toEqual(local);
    expect(fingerprint({ a: 1 })).toBe(fingerprint({ a: 1 }));
    expect(fingerprint(null)).toBe(fingerprint(undefined));
  });
  it("the editors that showed stale text after an AI action now use the server-following state", () => {
    expect(read("components/write/OutlineEditor.tsx")).toContain("useServerState<OutlineDoc | null>(initial, versionId, { dirty })");
    expect(read("components/write/ScriptStudio.tsx")).toContain("useServerState<ScriptDoc | null>(p.doc ?? p.draft, p.versionId, { dirty })");
    expect(read("components/pipeline/PitchStudio.tsx")).toContain("useServerFields(serverFields)");
    expect(read("components/pipeline/ApplicationDetail.tsx")).toContain("useServerFields(app.answers ?? EMPTY)");
  });
});

describe("onboarding country picker", () => {
  it("lists each country once, by two-letter code, sorted by name", () => {
    const codes = COUNTRIES.map(([c]) => c);
    expect(new Set(codes).size).toBe(codes.length);
    expect(codes.every((c) => /^[A-Z]{2}$/.test(c))).toBe(true);
    expect(codes).toEqual(expect.arrayContaining(["US", "GB", "IN", "AE", "SG", "NG", "BR"]));
    expect(codes).not.toContain("UK");
    const names = COUNTRIES.map(([, n]) => n);
    expect([...names].sort((a, b) => a.localeCompare(b, "en"))).toEqual(names);
    expect(countryName("in")).toBe("India");
    expect(countryName("ZZ")).toBeNull();
  });
  it("every listed code passes the three-question check", () => {
    for (const [code] of COUNTRIES) expect(validateThreeQuestions("apply", { expertise: "Patient safety in surgical teams", city: "Pune", countryCode: code, targetMonth: null })).toEqual({});
  });
});

describe("navigation and account", () => {
  const shell = read("components/AppShell.tsx");
  it("phones reach every section: six tabs, Amplify included", () => {
    expect(shell).toContain("grid-cols-6");
    expect(shell).not.toMatch(/ITEMS\.slice\(0, 5\)/);
  });
  it("there is a way to log out, on the Me page and in onboarding", () => {
    expect(read("app/(auth)/login/actions.ts")).toMatch(/export async function signOut\(\)[\s\S]*auth\.signOut\(\{ scope: "local" \}\)[\s\S]*redirect\(failed \? "\/login\?out=error" : "\/login\?out=1"\)/);
    expect(read("app/(app)/me/plan/page.tsx")).toContain("<form action={signOut}>");
    expect(read("app/onboarding/page.tsx")).toContain("<form action={signOut}>");
  });
  it("the Me page is not a second <main> inside the shell's main", () => {
    expect(read("app/(app)/me/plan/page.tsx")).not.toMatch(/<main\b/);
  });
  it("the site footer clears the fixed navigation inside the member shell", () => {
    expect(shell).toContain("data-app-shell");
    expect(read("app/styles/globals.css")).toMatch(/body:has\(\[data-app-shell\]\) > footer \{[^}]*padding-bottom/);
  });
  it("signed-out visitors are sent to log in from /reviews with the way back kept", () => {
    expect(read("middleware.ts")).toContain("lib/routes/member");
  });
});

describe("feedback after actions", () => {
  it("coming back from Stripe says what happened", () => {
    const plan = read("app/(app)/me/plan/page.tsx");
    expect(plan).toContain('sp.purchased === "1"');
    expect(plan).toContain('sp.addon === "1"');
    expect(read("app/pricing/page.tsx")).toContain('sp.canceled === "1"');
  });
  it("copy buttons outside Amplify confirm the copy", () => {
    for (const f of ["components/pipeline/ApplicationDetail.tsx", "components/pipeline/PitchStudio.tsx", "components/prior-stages/PriorStages.tsx", "components/events/CalendarLink.tsx"]) {
      const src = read(f);
      expect(src).toContain("CopyButton");
      expect(src).not.toMatch(/navigator\.clipboard/);
    }
  });
  it("an expired login link gets its own message", () => {
    expect(read("app/(auth)/login/page.tsx")).toContain('sp.error === "expired"');
  });
  it("optional application fields are not labelled optional twice", () => {
    expect(read("components/pipeline/ApplicationDetail.tsx")).toContain("/\\(optional\\)\\s*$/i.test(f.label)");
  });
});

// UX pass 2 (U31 to U34).
import { leavesPage } from "@/lib/ui/leavesPage";

describe("U31: an unreadable seat count is never shown as the regular price", () => {
  it("pricing keeps the count as null and holds the buttons instead of showing $97", () => {
    const page = read("app/pricing/page.tsx");
    expect(page).not.toContain("founding_seats_remaining ?? 0");
    expect(page).toContain("const foundingAvailable = seats === null || seats > 0 || foundingGrace;");
    expect(page).toContain("seatsUnknown");
  });
  it("the public counts API and the upgrade notice pass 'not known' through as null", () => {
    expect(read("app/api/public-counts/route.ts")).not.toContain("?? 0");
    expect(read("components/Gate.tsx")).toContain("useState<number | null>(null)");
  });
});

describe("U33: admin and curator tables replace every underscore", () => {
  it("no single-underscore replacement is left in the screens", () => {
    for (const f of ["app/(app)/admin/reports/page.tsx", "app/(app)/admin/billing/page.tsx", "components/admin/MembersTable.tsx", "components/curate/CuratorControls.tsx", "lib/catalogue/matching.ts"])
      expect(read(f), f).not.toContain('.replace("_", " ")');
  });
});

describe("U34: in-app links ask before leaving unsaved edits (lib/ui/leavesPage)", () => {
  const here = "https://app.example/write/script?v=1";
  it("asks for another page, another version of the same page, and another site", () => {
    expect(leavesPage({ href: "/today" }, here)).toBe(true);
    expect(leavesPage({ href: "https://app.example/write/script?v=2" }, here)).toBe(true);
    expect(leavesPage({ href: "https://elsewhere.example/" }, here)).toBe(true);
  });
  it("does not ask for a jump within the page, a new tab, a download or a mail link", () => {
    expect(leavesPage({ href: "https://app.example/write/script?v=1#beats" }, here)).toBe(false);
    expect(leavesPage({ href: "/today", target: "_blank" }, here)).toBe(false);
    expect(leavesPage({ href: "/api/export/script", download: true }, here)).toBe(false);
    expect(leavesPage({ href: "mailto:someone@example.com" }, here)).toBe(false);
    expect(leavesPage({ href: "/api/export/script/abc.pdf" }, here)).toBe(false);
  });
  it("both editors with a Save button use the guard", () => {
    expect(read("components/write/OutlineEditor.tsx")).toContain("useUnsavedWarning(dirty)");
    expect(read("components/write/ScriptStudio.tsx")).toContain("useUnsavedWarning(dirty)");
    expect(read("components/ui/useUnsavedWarning.ts")).toContain('document.addEventListener("click", onClick, true)');
  });
});

describe("U35 to U37: unsaved work and deletes on the other editors", () => {
  it("every editor with its own Save button asks before an in-app link drops unsaved work", () => {
    for (const f of ["components/find/OneSheetBuilder.tsx", "components/amplify/PressKit.tsx", "components/amplify/ArticlePitches.tsx", "components/amplify/ClipsQuotes.tsx", "components/write/TitleWorkshop.tsx", "components/write/SlidesRedact.tsx", "components/admin/AdminReviews.tsx"])
      expect(read(f), f).toContain("useUnsavedWarning(");
  });
  it("saved stories, practice answers, research cards and outcomes are deleted only after a confirmation", () => {
    for (const f of ["components/write/StoryBank.tsx", "components/find/InterviewPrep.tsx", "components/find/OrganizerResearch.tsx", "components/amplify/StatsOutcomes.tsx"])
      expect(read(f), f).toContain("window.confirm(");
  });
  it("Script Studio holds downloads and Restore, and the Outline holds Draft again, while edits are unsaved", () => {
    const studio = read("components/write/ScriptStudio.tsx");
    // One rule for all three downloads: no link while the text on screen is not the saved version (unsaved edits, a
    // step that is running, or a new draft being written).
    expect(studio).toContain('const exportBlocked = dirty ? "Save your edits first. The file is made from the saved version."');
    expect(studio).toContain("href={exportBlocked ? undefined : `/api/export/script/${p.versionId}.${extension}`}");
    expect(studio).toContain('variant="ghost" disabled={dirty} onClick={() => run("Restore"');
    expect(studio).toContain("Save your edits first to restore a version.");
    expect(read("components/write/OutlineEditor.tsx")).toContain("disabled={!hasBrief || dirty}");
  });
});

// UX pass 3 (U38+): regressions found by running the signed-in flows against a real database.
import { validateOrganizerResearch } from "@/lib/phase2b/validators";
import { shortDate, formatStatsTrend } from "@/lib/phase2-client";
import { computeActiveCelebrations } from "@/lib/phase2b-client";

describe("UX pass 3", () => {
  it("saves a research card that is not linked to an application", () => {
    const base = { event_name: "TEDxLeeds", theme: "", organizer_names: "", past_talks_notes: "", audience_profile: "", angle_fit: "", source_url: "" };
    expect(validateOrganizerResearch({ ...base, application_id: null })).toMatchObject({ event_name: "TEDxLeeds", application_id: null });
    expect(validateOrganizerResearch({ ...base, application_id: "" })?.application_id).toBeNull();
    expect(validateOrganizerResearch({ ...base })?.application_id).toBeNull();
    expect(validateOrganizerResearch({ ...base, application_id: "11111111-1111-1111-1111-111111111111" })?.application_id).toBe("11111111-1111-1111-1111-111111111111");
    expect(validateOrganizerResearch({ ...base, application_id: "not-an-id" })).toBeNull();
    expect(validateOrganizerResearch({ ...base, source_url: "not a link" })).toBeNull();
  });

  it("shows calendar days as written, never shifted by a time zone", () => {
    expect(shortDate("2026-12-23")).toBe("Dec 23, 2026");
    expect(shortDate("not-a-date")).toBe("not-a-date");
    const t = formatStatsTrend([{ on_date: "2026-12-01", views: 100, likes: null, comments: null }, { on_date: "2026-12-23", views: 150, likes: null, comments: null }] as any);
    expect(t.summary).toContain("between Dec 1, 2026 and Dec 23, 2026");
    expect(t.summary).not.toMatch(/\d{4}-\d{2}-\d{2}/);
  });

  it("keeps every earned milestone available so the banner can show the newest only", () => {
    const c = computeActiveCelebrations({ ideaLocked: true, applicationsCount: 1, scriptLocked: true, talkPublished: false, dismissedKeys: [] });
    expect(c.map((x) => x.key)).toEqual(["idea_locked", "first_application", "script_locked"]);
    expect(c.slice(-1)[0].key).toBe("script_locked");
  });

  it("keeps the drill queue fixed for the whole run and sends saved events to Saved events", () => {
    const src = (f: string) => readFileSync(join(process.cwd(), f), "utf8");
    expect(src("components/deliver/DrillRunner.tsx")).toContain("drillQueue(startRows, onlyDue)");
    expect(src("lib/journey/recommender.ts")).toMatch(/Start an application for a saved event[^\n]*href: "\/find\/targets"/);
    expect(src("app/(app)/find/events/actions.ts")).toContain("trialAllows(sb, user.id, eventId)");
  });
});

// UX retest 4 (U64 onwards).
describe("UX retest 4 fixes", () => {
  it("a week past its target never reads '9 of 3'", async () => {
    const { weekMessage, computeJourney } = await import("@/lib/journey/recommender");
    expect(weekMessage({ weekCompleted: 9, weekTarget: 3, weekPaused: false }, false)).toBe("Week done: you met your target of 3 and did 6 extra.");
    expect(weekMessage({ weekCompleted: 3, weekTarget: 3, weekPaused: false }, false)).toMatch(/^Week done: 3 of 3/);
    expect(read("../../packages/ui/src/primitives.tsx")).toContain("this week, plus ${extra} extra");
    const base = { path: "published" as const, stage: "amplify" as const, ideaCount: 0, ideaLocked: false, dossierChars: 0, trackedEvents: 0, applications: [], priorStages: 0, briefChars: 0, briefSaved: false, outlineFinal: false, scriptLocked: false, fitToTime: null, beatsMastered: 0, beatsTotal: 0, eventDate: null, published: true, launchSteps: 0, weekCompleted: 0, weekTarget: 3, weekPaused: false, now: new Date("2026-12-23T12:00:00Z") };
    const j = computeJourney(base);
    expect(j[1].note).toBe("skipped (talk published)");
    expect(j.slice(0, 6).every((s) => s.state === "done" && !/not started|no idea yet|brief 0/.test(s.note))).toBe(true);
    expect(computeJourney({ ...base, path: "invited", published: false, eventDate: "2027-06-02" })[5].note).toBe("event Jun 2, 2027");
  });
  it("removals ask first, and screen-reader text cannot widen the page", () => {
    expect(read("components/find/StageLadder.tsx")).toContain('window.confirm("Remove this step from your ladder?');
    // Now an in-line question (recs-c-confirms.test.ts runs it): still asks first, and names what goes with it.
    expect(read("components/events/TargetRow.tsx")).toMatch(/<InlineConfirm question=\{`Remove \$\{t\.name\} from your Saved events\?/);
    expect(read("components/amplify/StatsOutcomes.tsx")).toMatch(/delStat = [^\n]*window\.confirm/);
    expect(read("components/amplify/StatsOutcomes.tsx")).toContain('className="relative -mx-2 overflow-x-auto"');
  });
  it("a CSV with the wrong header row is reported, not counted as an import", () => {
    const a = read("app/(app)/curate/actions.ts");
    expect(a).toContain('code: "MISSING_COLUMNS"');
    expect(a).toContain('code: "IMPORT_FAILED"');
    expect(read("lib/catalogue/import.ts")).toContain("Could not save the list of changes for review");
    expect(read("components/curate/CuratorControls.tsx")).toContain("<Note msg={csv.msg} />");
  });
  it("staff without a talk get a way back from onboarding; members with a plan are not sold it again", () => {
    expect(read("app/onboarding/page.tsx")).toContain("Back to {staffHome.label}");
    expect(read("app/pricing/page.tsx")).toContain("You already have a plan.");
    expect(read("app/(app)/deliver/print/[what]/page.tsx")).toContain("nav, header, aside, footer, .no-print");
  });

  // UX pass 5 (U82 onwards).
  it("Suggest tags says so when nothing could be suggested", async () => {
    const { tagFailureText, tagSuccessText } = await import("@/lib/catalogue/tagMessages");
    expect(tagFailureText(4)).toMatch(/^Could not suggest tags: .* any of the 4 events tried\. Nothing was changed\./);
    expect(tagFailureText(1)).toContain("the 1 event tried");
    expect(tagSuccessText({ tagged: 0, tried: 0, failed: 0 })).toBe("Nothing to tag: every event with a theme already has tags.");
    expect(tagSuccessText({ tagged: 0, tried: 3, failed: 0 })).toBe("No tags fit the 3 events checked. Nothing was changed.");
    expect(tagSuccessText({ tagged: 1, tried: 1, failed: 0 })).toBe("Suggested tags for 1 event. Review and accept them below.");
    expect(tagSuccessText({ tagged: 2, tried: 5, failed: 3 })).toBe("Suggested tags for 2 events. Review and accept them below. 3 events could not be tagged; press the button again to retry.");
    const a = read("app/(app)/curate/actions.ts");
    expect(a).toContain('if (todo.length > 0 && n === 0 && failed > 0) return { ok: false, code: "AI_FAILED"');
    expect(read("components/curate/CuratorControls.tsx")).not.toContain("Suggested tags for ${d.tagged} events.");
  });
  it("the return path after login keeps its query, and staff land on their console", async () => {
    const { safeNextPath, staffLanding } = await import("@/lib/security/safePath");
    expect(read("middleware.ts")).toContain('url.searchParams.set("next", path + req.nextUrl.search)');
    expect(safeNextPath("/me/plan?purchased=1")).toBe("/me/plan?purchased=1");
    expect(staffLanding("admin", "/today")).toBe("/admin");
    expect(staffLanding("admin", "/admin/members?q=a")).toBe("/admin/members?q=a");
    expect(staffLanding("admin", "/curate?tab=diff")).toBe("/curate?tab=diff");
    expect(staffLanding("curator", "/curate?tab=diff")).toBe("/curate?tab=diff");
    expect(staffLanding("curator", "/admin")).toBe("/curate");
    expect(staffLanding("curator", "/curated-elsewhere")).toBe("/curate");
    expect(staffLanding("member", "/today")).toBeNull();
    expect(staffLanding(null, "/admin")).toBeNull();
  });
  it("Check completeness stays available after an edit and saves the brief before checking", () => {
    const form = read("components/write/BriefForm.tsx");
    expect(form).toContain("{p.briefId && can && <Button");
    expect(form).not.toContain("!p.isDraft && <Button");
    // The save before the check goes through saveFinalBrief, which waits for draft saves and sends the latest text.
    expect(form).toMatch(/if \(p\.isDraft \|\| edited\.current\) \{\s+const \{ r: s, current \} = await saveFinalBrief\(\);/);
    expect(read("app/(app)/write/actions.ts")).toContain("data: { id: row.id ?? null, briefId: row.id ?? null, revision: Number(row.revision ?? 0), isDraft: row.is_draft !== false, chars, saved: finalSave }");
    // The save note sits after the buttons, so "draft saved" appearing cannot move a button mid-click.
    expect(form.indexOf("Check completeness</Button>")).toBeLessThan(form.indexOf("more before Save opens"));
  });
  it("the interview save note sits below the buttons, so it cannot move Next prompt mid-click", () => {
    const form = read("components/idea-lab/InterviewForm.tsx");
    expect(form.indexOf("Next prompt</Button>")).toBeLessThan(form.indexOf("<SaveStatus"));
    expect(form).not.toContain("answered{savedAt");
  });
  it("autosaved text is saved when the member leaves the field, not only after the delay", () => {
    expect(read("components/write/BriefForm.tsx")).toContain("onBlur={flushDraft}");
    expect(read("components/idea-lab/InterviewForm.tsx")).toContain("<div onBlur={flush}>");
    expect(read("components/idea-lab/InterviewForm.tsx")).toContain(".trim().length < p.minChars");
  });
  it("a save fired by leaving a field never makes the buttons busy", () => {
    const hook = read("components/ui/useBlurSave.ts");
    expect(hook).not.toContain("useTransition");
    for (const f of ["components/pipeline/ApplicationDetail.tsx", "components/pipeline/PitchStudio.tsx", "components/events/TargetRow.tsx", "components/write/FactcheckPanel.tsx", "components/write/ScriptStudio.tsx", "components/write/BriefForm.tsx"]) expect(read(f), f).toContain("blurSave.save(");
    expect(read("components/pipeline/ApplicationDetail.tsx")).toContain("if (AUTOSAVED.includes(what)) blurSave.save(work); else start(work);");
    expect(read("components/write/BriefForm.tsx")).toMatch(/function flushDraft\(\) \{[^}]*void sendDraft\(/);
  });
  it("a member who arrived with a published talk is not shown an empty writing checklist", () => {
    expect(read("app/(app)/today/page.tsx")).toContain('input.path === "published" && input.briefChars === 0');
    expect(read("app/(app)/journey/page.tsx")).toContain("Your talk is already out.");
  });
});
