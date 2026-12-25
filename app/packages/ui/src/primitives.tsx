import * as React from "react";
import { Button, type ButtonProps } from "./button";
import { cx } from "./cx";

// Shared helpers and the smallest components: Button, Card, StatusBadge, RubricChip, LinterFlag,
// ProgressRing, WeekDots. Blueprint v1.6 Section 11.5 and 11.6. All colours come from the tokens in
// dist/tokens.css; nothing here hard-codes a colour.

export { cx, Button };
export type { ButtonProps };

// ---------------------------------------------------------------
// Card
// ---------------------------------------------------------------
export function Card({ className, milestone = false, ...rest }: React.HTMLAttributes<HTMLDivElement> & { milestone?: boolean }) {
  return (
    <div className={cx(
      "rounded-[var(--radius-card)] border bg-[var(--surface)] p-4",
      milestone ? "border-[var(--accent-outline)] bg-[color-mix(in_oklch,var(--accent-solid)_12%,var(--surface))]" : "border-[var(--border-subtle)]",
      className)} {...rest} />
  );
}

// ---------------------------------------------------------------
// LinkCard: a whole-card link ending in an arrow. Explicit compact variant avoids conflicting Tailwind classes.
// ---------------------------------------------------------------
export function linkCardClass({ current = false, compact = false, className }: { current?: boolean; compact?: boolean; className?: string } = {}) {
  return cx(
    "flex h-full min-h-11 gap-3 rounded-[var(--radius-card)] border bg-[var(--surface)] hover:bg-[var(--surface-2)]",
    compact ? "items-center px-4 py-3" : "items-start p-4",
    current ? "border-[var(--border-strong)]" : "border-[var(--border-subtle)]",
    className,
  );
}
export interface LinkCardProps extends Omit<React.AnchorHTMLAttributes<HTMLAnchorElement>, "href"> {
  href: string;
  current?: boolean;
  compact?: boolean;
}
export function LinkCard({ href, current = false, compact = false, className, children, ...rest }: LinkCardProps) {
  return (
    <a href={href} data-link-card className={linkCardClass({ current, compact, className })} {...rest}>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">{children}</span>
      <span aria-hidden="true" data-arrow className="shrink-0 self-center text-[var(--text-muted)]">→</span>
    </a>
  );
}

// ---------------------------------------------------------------
// StatusBadge: pipeline statuses. Colour never carries the meaning alone: every badge has a label
// and a glyph (blueprint 11.3 "always with a non-color cue").
// ---------------------------------------------------------------
export type PipelineStatus =
  | "planned" | "researching" | "drafting" | "ready" | "applied" | "follow_up_due" | "interview"
  | "accepted" | "declined" | "withdrawn" | "reapply";
const statusMeta: Record<PipelineStatus, { label: string; glyph: string; tone: "neutral" | "accent" | "success" | "danger" | "ai" }> = {
  planned: { label: "Planned", glyph: "○", tone: "neutral" },
  researching: { label: "Researching", glyph: "◔", tone: "neutral" },
  drafting: { label: "Drafting", glyph: "◑", tone: "neutral" },
  ready: { label: "Ready", glyph: "◕", tone: "accent" },
  applied: { label: "Applied", glyph: "●", tone: "accent" },
  follow_up_due: { label: "Follow-up due", glyph: "↻", tone: "accent" },
  interview: { label: "Interview", glyph: "◆", tone: "accent" },
  accepted: { label: "Accepted", glyph: "✓", tone: "success" },
  declined: { label: "Declined", glyph: "×", tone: "neutral" },
  withdrawn: { label: "Withdrawn", glyph: "–", tone: "neutral" },
  reapply: { label: "Reapply next cycle", glyph: "↺", tone: "neutral" },
};
const toneClass = {
  neutral: "bg-[var(--surface-2)] text-[var(--text-secondary)] border-[var(--border-subtle)]",
  accent: "bg-[var(--accent-solid)] text-[var(--accent-foreground)] border-transparent",
  success: "text-[var(--success-text)] border-[var(--success-text)] bg-transparent",
  danger: "text-[var(--danger-text)] border-[var(--danger-text)] bg-transparent",
  ai: "bg-[var(--ai-bg)] text-[var(--ai-text)] border-transparent",
};
export function StatusBadge({ status, className }: { status: PipelineStatus; className?: string }) {
  const m = statusMeta[status];
  return (
    <span className={cx("inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[0.8125rem] leading-[1.125rem] font-medium", toneClass[m.tone], className)}>
      <span aria-hidden="true">{m.glyph}</span>
      {m.label}
    </span>
  );
}

// ---------------------------------------------------------------
// RubricChip: Level 1 to 4. With showStandard the quoted standard is printed under the chip; without it the standard
// is still there for screen readers.
// ---------------------------------------------------------------
export function RubricChip({ criterion, level, standard, gated = false, showStandard = false }: { criterion: string; level: 1 | 2 | 3 | 4; standard: string; gated?: boolean; showStandard?: boolean }) {
  const meets = level >= 3;
  const chip = (
    <span
      className={cx("inline-flex items-center gap-2 self-start rounded-[var(--radius)] border px-2 py-1 text-[0.8125rem] leading-[1.125rem]",
        meets ? "border-[var(--success-text)] text-[var(--text)]" : "border-[var(--warning-text)] text-[var(--text)]")}>
      <span className="font-medium">{criterion}</span>
      <span className="tabular">Level {level} of 4</span>
      {!meets && <span aria-hidden="true">!</span>}
      <span className="sr-only">{meets ? "meets the standard" : "below the standard"}{gated ? ", required before locking" : ""}.{showStandard ? "" : ` Standard: ${standard}`}</span>
    </span>
  );
  if (!showStandard) return chip;
  return (
    <span className="flex flex-col gap-1">
      {chip}
      <span data-rubric-standard className="t-compact text-[var(--text-secondary)]">{standard}</span>
    </span>
  );
}

// ---------------------------------------------------------------
// LinterFlag: quotes the rule, the offending words, why, and the fix (blueprint 6.1, 13.2)
// ---------------------------------------------------------------
export interface LinterFlagData { rule: string; quote: string; why: string; fix: string; blocking?: boolean }
export function LinterFlag({ flag, onApplyFix }: { flag: LinterFlagData; onApplyFix?: (fix: string) => void }) {
  return (
    <div role="note" className={cx("rounded-[var(--radius)] border-l-4 bg-[var(--surface-2)] p-3 text-[0.875rem] leading-[1.25rem]",
      flag.blocking ? "border-[var(--danger-text)]" : "border-[var(--warning-text)]")}>
      <div className="flex flex-wrap items-baseline gap-2">
        <span className="t-label uppercase text-[var(--text-muted)]">{flag.rule}</span>
        <q className="text-[var(--text)]">{flag.quote}</q>
      </div>
      <p className="mt-1 text-[var(--text-secondary)]">{flag.why}</p>
      <div className="mt-2 flex items-center gap-3">
        <span className="text-[var(--text)]">Try: {flag.fix}</span>
        {onApplyFix && <Button size="sm" variant="secondary" onClick={() => onApplyFix(flag.fix)}>Use this</Button>}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------
// ProgressRing: per-pillar completion. Never a global percent hero (5.7).
// ---------------------------------------------------------------
export function ProgressRing({ value, label, size = 40 }: { value: number; label: string; size?: number }) {
  const r = (size - 6) / 2, c = 2 * Math.PI * r, v = Math.max(0, Math.min(1, value));
  return (
    <span className="inline-flex items-center gap-2" role="img" aria-label={`${label}: ${Math.round(v * 100)} percent complete`}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--border-subtle)" strokeWidth="4" />
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--accent-solid)" strokeWidth="4"
          strokeDasharray={`${c * v} ${c}`} strokeLinecap="round" transform={`rotate(-90 ${size / 2} ${size / 2})`} />
      </svg>
      <span className="t-label text-[var(--text-secondary)]">{label}</span>
    </span>
  );
}

// ---------------------------------------------------------------
// WeekDots: the weekly commitment unit. Weeks are celebrated, not days (5.3).
// ---------------------------------------------------------------
export function WeekDots({ completed, target, paused = false, onPause, onResume }:
  { completed: number; target: number; paused?: boolean; onPause?: () => void; onResume?: () => void }) {
  // Past the target the count stays at "3 of 3" and the surplus is named, so it never reads "9 of 3".
  const extra = Math.max(0, completed - target);
  const sessions = target === 1 ? "session" : "sessions";
  const count = extra > 0 ? `${target} of ${target} work ${sessions} this week, plus ${extra} extra` : `${completed} of ${target} work ${sessions} this week`;
  const dotCount = Math.max(1, target, completed);
  return (
    <div className="flex flex-wrap items-center gap-3">
      <div className="flex gap-1.5" role="img" aria-label={count}>
        {Array.from({ length: dotCount }).map((_, i) => (
          <span key={i} aria-hidden="true" className={cx("block h-3 w-3 rounded-full",
            i < completed ? "bg-[var(--accent-solid)]" : "border border-[var(--border)] bg-transparent")} />
        ))}
      </div>
      <span className="t-compact text-[var(--text-secondary)] tabular">{count}</span>
      {paused
        ? onResume && <Button size="sm" variant="ghost" onClick={onResume}>Resume week</Button>
        : onPause && <Button size="sm" variant="ghost" onClick={onPause}>Pause week</Button>}
    </div>
  );
}
