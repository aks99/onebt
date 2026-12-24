import type { KeyboardEvent } from "react";

// Roving tabindex and arrow-key navigation for custom role="radiogroup" button clusters.
export function onRadioGroupKeyDown<T extends string>(
  e: KeyboardEvent<HTMLElement>,
  options: readonly { value: T; disabled?: boolean }[],
  current: T,
  onSelect: (value: T) => void,
) {
  const enabled = options.filter((o) => !o.disabled);
  if (!enabled.length) return;
  const idx = enabled.findIndex((o) => o.value === current);
  let nextIdx = -1;
  if (e.key === "ArrowRight" || e.key === "ArrowDown") {
    nextIdx = idx < 0 ? 0 : (idx + 1) % enabled.length;
  } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
    nextIdx = idx < 0 ? enabled.length - 1 : (idx - 1 + enabled.length) % enabled.length;
  } else if (e.key === "Home") {
    nextIdx = 0;
  } else if (e.key === "End") {
    nextIdx = enabled.length - 1;
  } else {
    return;
  }
  e.preventDefault();
  const target = enabled[nextIdx];
  onSelect(target.value);
  const group = e.currentTarget.closest('[role="radiogroup"]');
  const buttons = group?.querySelectorAll<HTMLButtonElement>('[role="radio"]:not([disabled])');
  buttons?.[nextIdx]?.focus();
}

export function radioTabIndex<T extends string>(
  options: readonly { value: T; disabled?: boolean }[],
  current: T,
  value: T,
): 0 | -1 {
  const active = options.find((o) => o.value === current && !o.disabled);
  const focusValue = active ? active.value : options.find((o) => !o.disabled)?.value;
  return focusValue === value ? 0 : -1;
}
