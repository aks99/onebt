"use client";
import * as React from "react";
import { cx } from "./cx";

// ---------------------------------------------------------------
// Button: primary stage red, secondary outline, "milestone" (the same stage red), ghost, danger (rose, never brand red)
// ---------------------------------------------------------------
type ButtonVariant = "primary" | "secondary" | "milestone" | "ghost" | "danger";
export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: "sm" | "md" | "lg";
  loading?: boolean;
  loadingLabel?: string;
}
const buttonBase =
  "inline-flex items-center justify-center gap-2 text-center rounded-[var(--radius)] font-medium transition-colors " +
  "disabled:opacity-60 disabled:cursor-not-allowed min-w-[24px] pointer-coarse:min-w-11 " +
  "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)]";
const buttonVariants: Record<ButtonVariant, string> = {
  primary: "bg-[var(--primary)] text-[var(--primary-foreground)] hover:bg-[var(--primary-hover)]",
  secondary: "border border-[var(--border-strong)] bg-transparent text-[var(--text)] hover:bg-[var(--surface-2)]",
  milestone: "bg-[var(--accent-solid)] text-[var(--accent-foreground)] hover:bg-[var(--primary-hover)]",
  ghost: "bg-transparent text-[var(--text-secondary)] hover:bg-[var(--surface-2)]",
  danger: "bg-[var(--danger-solid)] text-[var(--danger-foreground)] hover:opacity-90",
};
// A minimum height with padding, not a fixed height: a long label wraps to two lines on a phone or at a large text size.
// 44px targets on touch screens (owner instruction 1 Nov 2026: web and mobile optimized); 40px with a pointer.
const buttonSizes = { sm: "min-h-9 pointer-coarse:min-h-11 px-3 py-1.5 text-[0.875rem]", md: "min-h-10 pointer-coarse:min-h-11 px-4 py-2 text-[1rem]", lg: "min-h-12 px-5 py-2 text-[1rem]" };

// Several buttons on a screen often share one `loading` flag. Only the one the member pressed changes its words;
// the others keep their own label and are disabled until the work is done.
export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = "primary", size = "md", loading = false, loadingLabel, className, children, disabled, onClick, ...rest }, ref) {
  const [pressed, setPressed] = React.useState(false);
  const wasLoading = React.useRef(false);
  // The work this press started has finished.
  React.useEffect(() => {
    if (wasLoading.current && !loading) setPressed(false);
    wasLoading.current = loading;
  }, [loading]);
  // A press that started nothing is forgotten, so a later save on the same screen does not relabel this button.
  React.useEffect(() => {
    if (!pressed || loading) return;
    const t = setTimeout(() => setPressed(false), 1500);
    return () => clearTimeout(t);
  }, [pressed, loading]);
  return (
    <button ref={ref} className={cx(buttonBase, buttonVariants[variant], buttonSizes[size], className)}
      disabled={disabled || loading} aria-busy={loading || undefined}
      onClick={(e) => { setPressed(true); onClick?.(e); }} {...rest}>
      {loading && pressed ? <span aria-live="polite">{loadingLabel ?? <>{children}…</>}</span> : children}
    </button>
  );
});
