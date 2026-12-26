import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { daysAgoText, daysLeftText, usDate, usDateLong, usDateShort, usDayLong, usMonthYear, usMonthYearLong, usWeekdayDate } from "@onebigtalk/ui";

// QW14: members and the public read dates in US form, everywhere.

describe("US dates", () => {
  it("has one form for each place", () => {
    const d = "2026-12-23";
    expect([usDate(d), usDateShort(d), usDateLong(d), usDayLong(d), usMonthYear(d), usMonthYearLong(d), usWeekdayDate(d)])
      .toEqual(["Dec 23, 2026", "Dec 23", "December 23, 2026", "December 23", "Dec 2026", "December 2026", "Wed, Dec 23"]);
  });
  it("keeps the calendar day at both ends of a UTC day, and takes a Date", () => {
    expect(usDate("2026-12-31T23:59:59Z")).toBe("Dec 31, 2026");
    expect(usDate("2027-01-01T00:00:00Z")).toBe("Jan 1, 2027");
    expect(usDate(new Date("2026-07-04T12:00:00Z"))).toBe("Jul 4, 2026");
  });
  it("gives back text that is not a date, and nothing for nothing", () => {
    for (const t of ["not-a-date", "tomorrow", "2026-13-45", "Winter 2026"]) expect(usDate(t)).toBe(t);
    expect([usDate(null), usDate(undefined), usDate("")]).toEqual(["", "", ""]);
  });
  it("counts days in words", () => {
    expect([12, 1, 0, -1].map(daysLeftText)).toEqual(["12 days left", "1 day left", "closes today", "closed"]);
    expect([0, 1, 12].map(daysAgoText)).toEqual(["today", "1 day ago", "12 days ago"]);
  });
  it("British dates are left on staff screens only", () => {
    const hits: string[] = [];
    const walk = (dir: string) => { for (const n of readdirSync(dir)) { const p = join(dir, n); if (statSync(p).isDirectory()) walk(p); else if (/\.tsx?$/.test(n) && readFileSync(p, "utf8").includes("en-GB")) hits.push(relative(process.cwd(), p)); } };
    for (const dir of ["app", "components", "lib", "../../packages/ui/src"]) walk(join(process.cwd(), dir));
    expect(hits.sort()).toEqual(["components/admin/ui.tsx", "lib/dates.ts"]);
  });
});
