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
    expect(read("components/write/OutlineEditor.tsx")).toContain("useServerState<OutlineDoc | null>(initial)");
    expect(read("components/write/ScriptStudio.tsx")).toContain("useServerState<ScriptDoc | null>(p.doc ?? p.draft)");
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
    expect(read("app/(auth)/login/actions.ts")).toMatch(/export async function signOut\(\)[\s\S]*auth\.signOut\(\)[\s\S]*redirect\("\/login\?out=1"\)/);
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
    expect(read("middleware.ts")).toMatch(/memberPrefixes = \[[^\]]*"\/reviews"/);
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
