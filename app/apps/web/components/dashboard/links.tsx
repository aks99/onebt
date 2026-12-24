import Link from "next/link";
import { cx, linkCardClass } from "@onebigtalk/ui";

export function Arrow({ className }: { className?: string }) {
  return (
    <span aria-hidden="true" data-arrow className={cx("shrink-0 text-[var(--text-muted)]", className)}>
      →
    </span>
  );
}

// A card with one destination: the whole card is the link and it ends in an arrow.
// Uses linkCardClass from @onebigtalk/ui so compact applies cleanly without conflicting Tailwind classes.
export function LinkCard({
  href,
  current = false,
  compact = false,
  className,
  children,
  ...rest
}: {
  href: string;
  current?: boolean;
  compact?: boolean;
  className?: string;
  children: React.ReactNode;
} & Omit<React.AnchorHTMLAttributes<HTMLAnchorElement>, "href">) {
  return (
    <Link href={href} data-link-card className={linkCardClass({ current, compact, className })} {...rest}>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">{children}</span>
      <Arrow className="self-center" />
    </Link>
  );
}

// A full-width link row inside a panel: the whole row is the link and it ends in an arrow.
export function RowLink({
  href,
  children,
  className = "t-compact font-medium",
}: {
  href: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <Link
      href={href}
      data-row-link
      className={cx("flex min-h-11 w-full items-center justify-between gap-3 underline-offset-2 hover:underline", className)}
    >
      <span className="min-w-0">{children}</span>
      <Arrow />
    </Link>
  );
}
