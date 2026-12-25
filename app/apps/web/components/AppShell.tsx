"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { cx } from "@onebigtalk/ui";
import { PRODUCT_NAME } from "@/lib/product";

// Navigation (5.2): a left rail with five top-level items on desktop, a bottom tab bar on phones
// (Today, Journey, Find, Write, Deliver, Amplify; Reviews and Me in the header). Built phone-first: 16px gutters, 44px targets,
// no horizontal scroll. The rail shows under md (768px) as tabs.

interface Item { href: string; label: string; short: string; glyph: string; tour?: "journey" | "pillars" }
const ITEMS: Item[] = [
  { href: "/today", label: "Today", short: "Today", glyph: "◎" },
  { href: "/journey", label: "Journey", short: "Journey", glyph: "⟶", tour: "journey" },
  { href: "/find/idea-lab", label: "FIND", short: "Find", glyph: "◇", tour: "pillars" },
  { href: "/write/brief", label: "WRITE", short: "Write", glyph: "✎", tour: "pillars" },
  { href: "/deliver/memorize", label: "DELIVER", short: "Deliver", glyph: "▷", tour: "pillars" },
  { href: "/amplify/launch", label: "AMPLIFY", short: "Amplify", glyph: "↗", tour: "pillars" },
];
const SUB: Record<string, { href: string; label: string }[]> = {
  "/find": [
    { href: "/find/idea-lab", label: "Idea Lab" }, { href: "/find/events", label: "Event Finder" }, { href: "/find/targets", label: "Targets" },
    { href: "/find/applications", label: "Applications" }, { href: "/find/pitch", label: "Pitch Pack" }, { href: "/find/prior-stages", label: "Prior Stages" },
    { href: "/find/interview-prep", label: "Interview Prep" }, { href: "/find/research", label: "Research" }, { href: "/find/one-sheet", label: "One-Sheet" }, { href: "/find/stage-ladder", label: "Stage Ladder" },
  ],
  "/write": [{ href: "/write/brief", label: "Idea Brief" }, { href: "/write/outline", label: "Outline" }, { href: "/write/script", label: "Script Studio" }, { href: "/write/factcheck", label: "Fact-check" }, { href: "/write/slides", label: "Slides & Redact" }, { href: "/write/stories", label: "Stories" }, { href: "/write/titles", label: "Titles" }],
  "/deliver": [{ href: "/deliver/memorize", label: "Memorize" }, { href: "/deliver/timer", label: "Practice timer" }],
  "/amplify": [
    { href: "/amplify/launch", label: "Launch plan" }, { href: "/amplify/clips", label: "Clips & Quotes" }, { href: "/amplify/press-kit", label: "Press kit" },
    { href: "/amplify/pitches", label: "Pitches" }, { href: "/amplify/stats", label: "Stats & Outcomes" },
  ],
};

function activeFor(path: string, item: Item) {
  const root = "/" + item.href.split("/")[1];
  return path === item.href || path.startsWith(root + "/") || path === root;
}

const LINK_FLAGS: Record<string, string[]> = {
  "/find/interview-prep": ["interview_prep"], "/find/research": ["event_intel"], "/find/stage-ladder": ["stage_ladder"],
  "/write/stories": ["story_extract"], "/write/titles": ["title_workshop"], "/write/slides": ["slides_checklist"],
  "/amplify/clips": ["clip_plan", "quote_cards"], "/amplify/press-kit": ["press_kit"],
  "/amplify/pitches": ["article_pitches"], "/amplify/stats": ["talk_stats", "outcome_capture"],
};
// These tools save and draft for members only (the server refuses a free-plan save). A free member can still open
// them, so the screen says so up front instead of answering every button with an error.
const MEMBER_TOOL_PATHS = [...Object.keys(LINK_FLAGS), "/find/one-sheet"];
export function AppShell({ children, talkTitle, rings, staff, admin, featureFlags = [], memberAccess = true }: { children: React.ReactNode; talkTitle?: string | null; rings?: Partial<Record<"find" | "write" | "deliver" | "amplify", number>>; staff?: boolean; admin?: boolean; featureFlags?: string[]; memberAccess?: boolean }) {
  const path = usePathname() ?? "";
  const section = "/" + path.split("/")[1];
  const enabled = new Set(featureFlags);
  const visibleItems = ITEMS;
  const showCurate = !!staff || path.startsWith("/curate") || path.startsWith("/admin");
  const showAdmin = !!admin || path.startsWith("/admin");
  const sub = SUB[section]?.filter((link) => !LINK_FLAGS[link.href] || LINK_FLAGS[link.href].some((flag) => enabled.has(flag)));
  return (
    <div data-app-shell className="min-h-dvh bg-[var(--bg)] text-[var(--text)]">
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded focus:bg-[var(--surface)] focus:p-2">Skip to content</a>
      <header data-tour-chrome="top" className="sticky top-0 z-30 flex h-14 items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--surface)] px-4 md:pl-[calc(var(--rail)+16px)]">
        <div className="flex min-w-0 items-center gap-3">
          <Link href="/today" className="t-title shrink-0 whitespace-nowrap md:hidden">{PRODUCT_NAME}</Link>
          {talkTitle && <span className="t-compact truncate text-[var(--text-secondary)]">Talk: {talkTitle}</span>}
        </div>
        <div className="flex items-center">
          <Link href="/reviews" aria-current={path.startsWith("/reviews") ? "page" : undefined} className="flex h-11 min-w-11 items-center justify-center rounded-[var(--radius)] px-3 t-compact hover:bg-[var(--surface-2)] md:hidden">Reviews</Link>
          <Link href="/me/plan" data-tour="me" aria-current={path.startsWith("/me") ? "page" : undefined} className={cx("flex h-11 min-w-11 items-center justify-center rounded-[var(--radius)] px-3 t-compact hover:bg-[var(--surface-2)]", path.startsWith("/me") && "bg-[var(--surface-2)] font-medium")} aria-label="Me: plan, settings and log out">Me</Link>
        </div>
      </header>

      {/* Staff links on phones, where the rail is hidden. A row of their own: the header has no room for two more. */}
      {(showCurate || showAdmin) && (
        <nav aria-label="Staff" className="border-b border-[var(--border-subtle)] bg-[var(--surface)] md:hidden">
          <ul className="flex gap-1 px-4 py-1">
            {showCurate && <li><Link href="/curate" aria-current={path.startsWith("/curate") ? "page" : undefined} className={cx("flex h-11 items-center rounded-[var(--radius)] px-3 t-compact", path.startsWith("/curate") ? "bg-[var(--surface-2)] font-medium" : "hover:bg-[var(--surface-2)]")}>Curator Console</Link></li>}
            {showAdmin && <li><Link href="/admin" aria-current={path.startsWith("/admin") ? "page" : undefined} className={cx("flex h-11 items-center rounded-[var(--radius)] px-3 t-compact", path.startsWith("/admin") ? "bg-[var(--surface-2)] font-medium" : "hover:bg-[var(--surface-2)]")}>Admin</Link></li>}
          </ul>
        </nav>
      )}

      {/* Desktop rail */}
      <nav aria-label="Main" className="fixed inset-y-0 left-0 z-40 hidden w-[var(--rail)] flex-col border-r border-[var(--border-subtle)] bg-[var(--surface)] p-3 md:flex">
        <Link href="/today" className="t-title mb-6 block px-2 pt-2">{PRODUCT_NAME}</Link>
        {visibleItems.map((it) => {
          const active = activeFor(path, it);
          const ringKey = it.href.split("/")[1] as keyof NonNullable<typeof rings>;
          const ring = rings?.[ringKey];
          return (
            <Link key={it.href} href={it.href} data-tour={it.tour} aria-current={active ? "page" : undefined}
              className={cx("mb-1 flex h-11 items-center justify-between rounded-[var(--radius)] px-3 t-body", active ? "bg-[var(--surface-2)] font-medium" : "hover:bg-[var(--surface-2)]")}>
              <span className="flex items-center gap-2"><span aria-hidden>{it.glyph}</span>{it.label}</span>
              {typeof ring === "number" && <span className="t-metadata tabular text-[var(--text-muted)]" aria-label={`${ring}% complete`}>{ring}%</span>}
            </Link>
          );
        })}
        <div className="mt-auto flex flex-col gap-1">
          {showCurate && <Link href="/curate" aria-current={path.startsWith("/curate") ? "page" : undefined} className={cx("flex h-11 items-center rounded-[var(--radius)] px-3 t-body", path.startsWith("/curate") ? "bg-[var(--surface-2)] font-medium" : "hover:bg-[var(--surface-2)]")}>Curator Console</Link>}
          {showAdmin && <Link href="/admin" aria-current={path.startsWith("/admin") ? "page" : undefined} className={cx("flex h-11 items-center rounded-[var(--radius)] px-3 t-body", path.startsWith("/admin") ? "bg-[var(--surface-2)] font-medium" : "hover:bg-[var(--surface-2)]")}>Admin</Link>}
          <Link href="/reviews" aria-current={path.startsWith("/reviews") ? "page" : undefined} className={cx("flex h-11 items-center rounded-[var(--radius)] px-3 t-body", path.startsWith("/reviews") ? "bg-[var(--surface-2)] font-medium" : "hover:bg-[var(--surface-2)]")}>Reviews</Link>
          <Link href="/me/plan" aria-current={path.startsWith("/me") ? "page" : undefined} className={cx("flex h-11 items-center rounded-[var(--radius)] px-3 t-body", path.startsWith("/me") ? "bg-[var(--surface-2)] font-medium" : "hover:bg-[var(--surface-2)]")}>Me</Link>
        </div>
      </nav>

      {/* Section sub-navigation (scrolls sideways on phones, never the page) */}
      {sub && (
        <nav aria-label="Section" className="border-b border-[var(--border-subtle)] bg-[var(--surface)] md:pl-[var(--rail)]">
          <ul className="flex gap-1 overflow-x-auto px-4 py-2 [scrollbar-width:none]">
            {sub.map((s) => (
              <li key={s.href} className="shrink-0">
                <Link href={s.href} aria-current={path.startsWith(s.href) ? "page" : undefined}
                  className={cx("flex h-10 items-center rounded-[var(--radius)] px-3 t-compact", path.startsWith(s.href) ? "bg-[var(--surface-2)] font-medium" : "hover:bg-[var(--surface-2)]")}>{s.label}</Link>
              </li>
            ))}
          </ul>
        </nav>
      )}

      <main id="main" className="mx-auto w-full max-w-[var(--content-max)] px-4 pb-24 pt-6 md:pb-10 md:pl-[calc(var(--rail)+24px)] md:pr-6">
        {!memberAccess && MEMBER_TOOL_PATHS.includes(path) && (
          <p role="note" className="mb-4 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface-2)] p-3 t-compact">This is a member tool. On the free plan, or while your plan is paused, you can look around, but saving and AI drafts here need an active membership. <Link href="/me/plan" className="underline">See the plans</Link></p>
        )}
        {children}
      </main>

      {/* Phone tab bar */}
      <nav aria-label="Main" data-tour-chrome="bottom" className="fixed inset-x-0 bottom-0 z-40 grid grid-cols-6 border-t border-[var(--border-subtle)] bg-[var(--surface)] pb-[env(safe-area-inset-bottom)] md:hidden">
        {ITEMS.map((it) => {
          const active = activeFor(path, it);
          return (
            <Link key={it.href} href={it.href} data-tour={it.tour} aria-current={active ? "page" : undefined}
              className={cx("flex h-14 min-w-0 flex-col items-center justify-center gap-0.5 t-metadata", active ? "text-[var(--text)] font-medium" : "text-[var(--text-secondary)]")}>
              <span aria-hidden className="text-[18px] leading-none">{it.glyph}</span>{it.short}
            </Link>
          );
        })}
      </nav>
    </div>
  );
}
