"use client";
import { Fragment, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { cx } from "@onebigtalk/ui";
import { Wordmark } from "@/components/brand/Wordmark";
import { GuideBar } from "@/components/guide/GuideBar";
import { useUiMode } from "@/components/ui/GuidedHint";
import { StageRail } from "@/components/shell/StageRail";
import { NextStepBar } from "@/components/shell/NextStepBar";
import { StepKicker } from "@/components/shell/StepKicker";
import { STEPS } from "@/lib/workspace/steps";
import type { WorkspaceView } from "@/lib/workspace/types";

// Navigation (5.2): a left rail with five top-level items on desktop, a bottom tab bar on phones
// (Today, Journey, Find, Write, Deliver, Amplify; Reviews and My account in the header). Built phone-first: 16px gutters, 44px targets,
// no horizontal scroll. The rail shows under md (768px) as tabs. In Guided mode a line under the navigation says which
// of the 7 steps the screen belongs to and what comes next (GuideBar).

interface Item { href: string; label: string; short: string; glyph: string; tour?: "journey" | "pillars" }
const ITEMS: Item[] = [
  { href: "/today", label: "Today", short: "Today", glyph: "◎" },
  { href: "/journey", label: "Journey", short: "Journey", glyph: "⟶", tour: "journey" },
  { href: "/find/idea-lab", label: "FIND", short: "Find", glyph: "◇", tour: "pillars" },
  { href: "/write/brief", label: "WRITE", short: "Write", glyph: "✎", tour: "pillars" },
  { href: "/deliver/memorize", label: "DELIVER", short: "Deliver", glyph: "▷", tour: "pillars" },
  { href: "/amplify/launch", label: "AMPLIFY", short: "Amplify", glyph: "↗", tour: "pillars" },
];
// The entries marked main are the main path, in order; the rest are listed after "More tools". Each label is the title of
// the screen it opens. They carry no numbers: "Step N of 7" in the guide line is the only step number on a screen (P1-M2).
interface SubItem { href: string; label: string; main?: true }
const SUB: Record<string, SubItem[]> = {
  "/find": [
    { href: "/find/idea-lab", label: "Idea Lab", main: true }, { href: "/find/events", label: "Event Finder", main: true }, { href: "/find/targets", label: "Saved events", main: true },
    { href: "/find/pitch", label: "Pitch Pack", main: true }, { href: "/find/applications", label: "Applications", main: true }, { href: "/find/prior-stages", label: "Prior stages" },
    { href: "/find/interview-prep", label: "Interview prep" }, { href: "/find/research", label: "Organizer research" }, { href: "/find/one-sheet", label: "Speaker one-sheet" }, { href: "/find/stage-ladder", label: "Stage ladder" },
  ],
  "/write": [
    { href: "/write/brief", label: "Idea Brief", main: true }, { href: "/write/outline", label: "Outline", main: true }, { href: "/write/script", label: "Script Studio", main: true },
    { href: "/write/factcheck", label: "Fact-check" }, { href: "/write/slides", label: "Slides & Redact" }, { href: "/write/stories", label: "Story bank" }, { href: "/write/titles", label: "Titles and catchphrase" },
  ],
  "/deliver": [{ href: "/deliver/memorize", label: "Memorize", main: true }, { href: "/deliver/timer", label: "Practice timer", main: true }],
  "/amplify": [
    { href: "/amplify/launch", label: "Launch plan", main: true }, { href: "/amplify/clips", label: "Clips & Quotes" }, { href: "/amplify/press-kit", label: "Press kit" },
    { href: "/amplify/pitches", label: "Pitches" }, { href: "/amplify/stats", label: "Stats & Outcomes" },
  ],
};
// The open screen is marked by more than its background: a bar along the edge.
const RAIL_ACTIVE = "bg-[var(--accent-soft)] font-medium shadow-[inset_3px_0_0_var(--accent-outline)]";
const SUB_ACTIVE = "bg-[var(--accent-soft)] font-medium shadow-[inset_0_-3px_0_var(--accent-outline)]";
const TAB_ACTIVE = "text-[var(--text)] font-medium shadow-[inset_0_3px_0_var(--accent-outline)]";

// Section tabs scroll sideways on a phone. Keep the open tab in view, and show a soft edge where more tabs wait
// (P1-L7). Only the tab row is moved, never the page, so the position of the screen below does not jump.
function useSectionTabs(path: string) {
  const list = useRef<HTMLUListElement>(null);
  const [edges, setEdges] = useState({ start: false, end: false });
  useEffect(() => {
    const ul = list.current;
    if (!ul) return;
    const measure = () => setEdges({ start: ul.scrollLeft > 1, end: ul.scrollLeft + ul.clientWidth < ul.scrollWidth - 1 });
    const reduced = () => typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const center = (smooth: boolean) => {
      const active = ul.querySelector<HTMLElement>('[aria-current="page"]');
      if (!active || ul.scrollWidth <= ul.clientWidth) return;
      const left = Math.max(0, Math.min(ul.scrollWidth - ul.clientWidth, active.offsetLeft - (ul.clientWidth - active.offsetWidth) / 2));
      if (typeof ul.scrollTo === "function") ul.scrollTo({ left, behavior: smooth && !reduced() ? "smooth" : "auto" });
      else ul.scrollLeft = left;
    };
    // A new screen glides to its tab. A change of width (a turned phone, a new text size) puts the tab back in the
    // middle at once: a glide on every resize step would jump about.
    center(true);
    measure();
    const onResize = () => { center(false); measure(); };
    ul.addEventListener("scroll", measure, { passive: true });
    // The row itself and each tab are watched: a larger text size widens the tabs, not the row.
    // An observer reports once as soon as it starts; that first report is skipped so it does not cut the glide short.
    let started = false;
    const watcher = typeof ResizeObserver === "function" ? new ResizeObserver(() => { if (started) onResize(); started = true; }) : null;
    if (watcher) { watcher.observe(ul); Array.from(ul.children).forEach((c) => watcher.observe(c)); }
    else window.addEventListener("resize", onResize);
    return () => { ul.removeEventListener("scroll", measure); watcher?.disconnect(); window.removeEventListener("resize", onResize); };
  }, [path]);
  return { list, edges };
}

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
// The workspace screens that save and draft for members only (the registry marks them) carry the same notice.
const MEMBERS_ONLY_STEP_PATHS = STEPS.filter((s) => s.membersOnly).map((s) => s.href);
export function AppShell({ children, talkTitle, rings, staff, admin, featureFlags = [], memberAccess = true, workspace = null }: { children: React.ReactNode; talkTitle?: string | null; rings?: Partial<Record<"find" | "write" | "deliver" | "amplify", number>>; staff?: boolean; admin?: boolean; featureFlags?: string[]; memberAccess?: boolean; workspace?: WorkspaceView | null }) {
  const path = usePathname() ?? "";
  const section = "/" + path.split("/")[1];
  const enabled = new Set(featureFlags);
  const mode = useUiMode();
  const visibleItems = ITEMS;
  const showCurate = !!staff || path.startsWith("/curate") || path.startsWith("/admin");
  const showAdmin = !!admin || path.startsWith("/admin");
  const sub = SUB[section]?.filter((link) => !LINK_FLAGS[link.href] || LINK_FLAGS[link.href].some((flag) => enabled.has(flag)));
  const tabs = useSectionTabs(path);
  const firstTool = sub?.findIndex((link) => !link.main) ?? -1;
  return (
    <div data-app-shell className="min-h-dvh bg-[var(--bg)] text-[var(--text)]">
      <a href="#main" className="sr-only skip-link">Skip to content</a>
      {/* On a phone with large text the links drop to a second line instead of running into the product name. Under 375px the
          logo is a little smaller, so at Standard text size the header still fits on one line. */}
      <header data-tour-chrome="top" className="sticky top-0 z-30 flex min-h-14 flex-wrap items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--surface)] px-4 sm:flex-nowrap md:pl-[calc(var(--rail)+16px)]">
        <div className="flex min-w-0 items-center gap-3">
          <Link href="/today" className="t-title shrink-0 whitespace-nowrap max-[374px]:text-[1.2rem]! md:hidden"><Wordmark /></Link>
          {talkTitle && <span className="hidden t-compact truncate text-[var(--text-secondary)] sm:inline">Talk: {talkTitle}</span>}
        </div>
        <div className="ml-auto flex items-center">
          <Link href="/reviews" aria-current={path.startsWith("/reviews") ? "page" : undefined} className="flex h-11 min-w-11 items-center justify-center rounded-[var(--radius)] px-3 t-compact hover:bg-[var(--surface-2)] md:hidden">Reviews</Link>
          <Link href="/me/plan" data-tour="me" aria-current={path.startsWith("/me") ? "page" : undefined} className={cx("flex h-11 min-w-11 items-center justify-center whitespace-nowrap rounded-[var(--radius)] px-3 t-compact hover:bg-[var(--surface-2)]", path.startsWith("/me") && "bg-[var(--surface-2)] font-medium")} aria-label="My account: plan, settings and log out">My account</Link>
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
        <Link href="/today" className={workspace ? "t-title mb-3 block shrink-0 px-2 pt-2" : "t-title mb-6 block px-2 pt-2"}><Wordmark /></Link>
        {workspace && <StageRail view={workspace} path={path} />}
        {!workspace && visibleItems.map((it) => {
          const active = activeFor(path, it);
          const ringKey = it.href.split("/")[1] as keyof NonNullable<typeof rings>;
          const ring = rings?.[ringKey];
          return (
            <Link key={it.href} href={it.href} data-tour={it.tour} aria-current={active ? "page" : undefined}
              className={cx("mb-1 flex h-11 items-center justify-between rounded-[var(--radius)] px-3 t-body", active ? RAIL_ACTIVE : "hover:bg-[var(--surface-2)]")}>
              <span className="flex items-center gap-2"><span aria-hidden>{it.glyph}</span>{it.label}</span>
              {typeof ring === "number" && <span className="t-metadata tabular text-[var(--text-muted)]" aria-label={`${ring}% complete`}>{ring}%</span>}
            </Link>
          );
        })}
        <div className="mt-auto flex flex-col gap-1">
          {showCurate && <Link href="/curate" aria-current={path.startsWith("/curate") ? "page" : undefined} className={cx("flex h-11 items-center rounded-[var(--radius)] px-3 t-body", path.startsWith("/curate") ? RAIL_ACTIVE : "hover:bg-[var(--surface-2)]")}>Curator Console</Link>}
          {showAdmin && <Link href="/admin" aria-current={path.startsWith("/admin") ? "page" : undefined} className={cx("flex h-11 items-center rounded-[var(--radius)] px-3 t-body", path.startsWith("/admin") ? RAIL_ACTIVE : "hover:bg-[var(--surface-2)]")}>Admin</Link>}
          <Link href="/reviews" aria-current={path.startsWith("/reviews") ? "page" : undefined} className={cx("flex h-11 items-center rounded-[var(--radius)] px-3 t-body", path.startsWith("/reviews") ? RAIL_ACTIVE : "hover:bg-[var(--surface-2)]")}>Reviews</Link>
          <Link href="/me/plan" aria-current={path.startsWith("/me") ? "page" : undefined} className={cx("flex h-11 items-center rounded-[var(--radius)] px-3 t-body", path.startsWith("/me") ? RAIL_ACTIVE : "hover:bg-[var(--surface-2)]")}>My account</Link>
        </div>
      </nav>

      {/* The next-step bar sits after the rail and before the content, which keeps the tab order: skip link, header, rail, bar, content. */}
      {workspace && <NextStepBar view={workspace} path={path} />}

      {/* Section sub-navigation: scrolls sideways on phones (never the page), wraps from tablet width up. */}
      {sub && (
        <nav aria-label="Section" className="relative border-b border-[var(--border-subtle)] bg-[var(--surface)] md:pl-[var(--rail)]">
          <ul ref={tabs.list} className="relative flex gap-1 overflow-x-auto px-4 py-2 [scrollbar-width:none] md:flex-wrap md:overflow-visible">
            {sub.map((s, i) => (
              <Fragment key={s.href}>
                {i === firstTool && <li className="flex h-11 shrink-0 items-center px-3 t-compact text-[var(--text-secondary)]">More tools</li>}
                <li className="shrink-0">
                  <Link href={s.href} aria-current={path.startsWith(s.href) ? "page" : undefined}
                    className={cx("flex h-11 items-center rounded-[var(--radius)] px-3 t-compact", path.startsWith(s.href) ? SUB_ACTIVE : "hover:bg-[var(--surface-2)]")}>{s.label}</Link>
                </li>
              </Fragment>
            ))}
          </ul>
          {/* Edge fades say there are more tabs to scroll to. Phones only: from tablet width the tabs wrap. */}
          {tabs.edges.start && <span aria-hidden data-tabs-fade="start" className="pointer-events-none absolute inset-y-0 left-0 w-8 bg-linear-to-r from-[var(--surface)] to-transparent md:hidden" />}
          {tabs.edges.end && <span aria-hidden data-tabs-fade="end" className="pointer-events-none absolute inset-y-0 right-0 w-8 bg-linear-to-l from-[var(--surface)] to-transparent md:hidden" />}
        </nav>
      )}

      {mode === "guided" && !workspace && <GuideBar path={path} />}

      <main id="main" className="mx-auto w-full max-w-[var(--content-max)] px-4 pb-24 pt-6 md:pb-10 md:pl-[calc(var(--rail)+24px)] md:pr-6">
        {workspace && <StepKicker path={path} />}
        {(!memberAccess && MEMBER_TOOL_PATHS.includes(path) || !memberAccess && MEMBERS_ONLY_STEP_PATHS.includes(path)) && (
          <p role="note" className="mb-4 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface-2)] p-3 t-compact">This is a member tool. On the free plan, or while your plan is paused, you can look around, but saving and drafts from our system here need an active membership. <Link href="/me/plan" className="underline">See the plans</Link></p>
        )}
        {children}
      </main>

      {/* Phone tab bar */}
      <nav aria-label="Main" data-tour-chrome="bottom" className="fixed inset-x-0 bottom-0 z-40 grid grid-cols-6 border-t border-[var(--border-subtle)] bg-[var(--surface)] pb-[env(safe-area-inset-bottom)] md:hidden">
        {ITEMS.map((it) => {
          const active = activeFor(path, it);
          return (
            <Link key={it.href} href={it.href} data-tour={it.tour} aria-current={active ? "page" : undefined}
              className={cx("flex h-14 min-w-0 flex-col items-center justify-center gap-0.5 t-metadata text-[length:min(0.75rem,4.4vw)]!", active ? TAB_ACTIVE : "text-[var(--text-secondary)]")}>
              <span aria-hidden className="text-[1.125rem] leading-none">{it.glyph}</span>{it.short}
            </Link>
          );
        })}
      </nav>
    </div>
  );
}
