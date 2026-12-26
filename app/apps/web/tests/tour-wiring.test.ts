import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const WEB_ROOT = process.cwd();

function walkCodeFiles(dir: string): string[] {
  const out: string[] = [];
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (name === "node_modules" || name === ".next") continue;
    const st = statSync(full);
    if (st.isDirectory()) out.push(...walkCodeFiles(full));
    else if (/\.(ts|tsx)$/.test(name)) out.push(full);
  }
  return out;
}

function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/[^\n]*/g, "");
}

describe("tour wiring guards", () => {
  it("preserves mode={uiMode} on UiModeProvider and mounts TourProvider in app/(app)/layout.tsx (Critical #3)", () => {
    const layout = readFileSync(resolve(WEB_ROOT, "app/(app)/layout.tsx"), "utf8");
    expect(layout).toContain("<UiModeProvider mode={uiMode}>");
    expect(layout).toContain("<TourProvider");
    expect(layout).toContain("memberAccess={!!memberAccess}");
    expect(layout).toContain("display_name");
  });

  it("tags AppShell anchors correctly and never tags desktop rail second Me link (Medium #19)", () => {
    const shell = readFileSync(resolve(WEB_ROOT, "components/AppShell.tsx"), "utf8");
    expect(shell).toContain('label: "DELIVER", short: "Deliver"');
    expect(shell).toContain('data-tour-chrome="top"');
    expect(shell).toContain('data-tour-chrome="bottom"');
    expect(shell).toContain('data-tour="me"');
    expect(shell).toContain('tour: "journey"');
    expect(shell).toContain('tour: "pillars"');

    // Only ONE data-tour="me" exists, and the desktop rail Me link inside <div className="mt-auto"> has NO data-tour.
    const meTourMatches = shell.match(/data-tour="me"/g) ?? [];
    expect(meTourMatches).toHaveLength(1);
    const railFooterMatch = shell.match(/<div className="mt-auto[\s\S]*?<\/div>/);
    expect(railFooterMatch).toBeTruthy();
    expect(railFooterMatch?.[0] ?? "").not.toContain("data-tour");
  });

  it("scopes 1C landing check to acknowledgeExpectations (Critical #1)", () => {
    const actionsSrc = readFileSync(resolve(WEB_ROOT, "app/onboarding/actions.ts"), "utf8");
    const ackMatch = actionsSrc.match(/export async function acknowledgeExpectations[\s\S]*?\n\}/);
    expect(ackMatch).toBeTruthy();
    const ackBody = ackMatch?.[0] ?? "";
    expect(ackBody).toContain("redirect(postOnboardingLanding(user.created_at))");
    expect(ackBody).not.toContain('"/journey"');
    expect(ackBody).not.toContain('"/today"');

    const onboardingPage = readFileSync(resolve(WEB_ROOT, "app/onboarding/page.tsx"), "utf8");
    expect(onboardingPage).toContain("landing={postOnboardingLanding(user.created_at)}");
    expect(onboardingPage).not.toContain("components/tour");
    expect(onboardingPage).not.toContain("@/lib/tour/");

    const ackClient = readFileSync(resolve(WEB_ROOT, "components/onboarding/ExpectationsAck.tsx"), "utf8");
    expect(ackClient).toContain("router.push(landing)");
    expect(ackClient).not.toContain('"/journey"');
    expect(ackClient).not.toContain('"/today"');
  });

  it("enforces decision 2B: no leftover account-age auto-tour gates anywhere", () => {
    expect(existsSync(resolve(WEB_ROOT, "lib/tour/eligibility.ts"))).toBe(false);
    const files = [
      ...walkCodeFiles(resolve(WEB_ROOT, "app")),
      ...walkCodeFiles(resolve(WEB_ROOT, "components")),
      ...walkCodeFiles(resolve(WEB_ROOT, "lib")),
    ];
    for (const file of files) {
      const code = readFileSync(file, "utf8");
      expect(code, file).not.toContain("TOUR_AUTO_SINCE");
      expect(code, file).not.toContain("isAutoEligible");
      expect(code, file).not.toContain("autoEligible");
    }
  });

  it("makes Me page the only producer of tour=1 in app source, ignoring comments (Medium #19)", () => {
    const mePage = readFileSync(resolve(WEB_ROOT, "app/(app)/me/plan/page.tsx"), "utf8");
    expect(mePage).toContain('href="/today?tour=1"');
    expect(mePage).toContain("expectation_acknowledged_at");

    const files = [
      ...walkCodeFiles(resolve(WEB_ROOT, "app")),
      ...walkCodeFiles(resolve(WEB_ROOT, "components")),
      ...walkCodeFiles(resolve(WEB_ROOT, "lib")),
    ];
    const producers: string[] = [];
    for (const file of files) {
      const rel = file.replace(WEB_ROOT + "/", "");
      const codeNoComments = stripComments(readFileSync(file, "utf8"));
      if (/tour=1/.test(codeNoComments)) producers.push(rel);
    }
    expect(producers).toEqual(["app/(app)/me/plan/page.tsx"]);
  });

  it("enforces one-way import graph and keeps root layout free of tour imports", () => {
    const rootLayout = readFileSync(resolve(WEB_ROOT, "app/layout.tsx"), "utf8");
    expect(rootLayout).not.toContain("components/tour");
    expect(rootLayout).not.toContain("lib/tour");

    for (const file of walkCodeFiles(resolve(WEB_ROOT, "components/tour"))) {
      if (file.endsWith("/index.ts")) continue;
      const src = readFileSync(file, "utf8");
      expect(src, file).not.toMatch(/from\s+["']\.\/index["']/);
      expect(src, file).not.toMatch(/from\s+["']@\/components\/tour["']/);
      expect(src, file).not.toContain("components/dashboard");
    }

    for (const file of walkCodeFiles(resolve(WEB_ROOT, "components/dashboard"))) {
      const src = readFileSync(file, "utf8");
      expect(src, file).not.toContain("components/tour");
    }
  });

  it("keeps tour.css free of hex colours, touch-action, overflow: hidden, and includes reduced motion", () => {
    const css = readFileSync(resolve(WEB_ROOT, "app/styles/tour.css"), "utf8");
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(css).not.toContain("touch-action");
    expect(css).not.toContain("overflow: hidden");
    expect(css).toContain("prefers-reduced-motion: reduce");
    expect(css).toContain("0.22s");

    const globals = readFileSync(resolve(WEB_ROOT, "app/styles/globals.css"), "utf8");
    expect(globals).toContain('@import "./tour.css";');
  });

  it("declares no tour library and keeps required test dependencies", () => {
    const pkg = JSON.parse(readFileSync(resolve(WEB_ROOT, "package.json"), "utf8")) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const allDeps = { ...pkg.dependencies, ...pkg.devDependencies };
    for (const banned of ["driver.js", "shepherd.js", "intro.js", "react-joyride"]) {
      expect(allDeps[banned]).toBeUndefined();
    }
    for (const req of ["@types/react-dom", "@testing-library/react", "@testing-library/dom", "@testing-library/user-event", "jsdom"]) {
      expect(pkg.devDependencies?.[req]).toBeTruthy();
    }
  });
});
