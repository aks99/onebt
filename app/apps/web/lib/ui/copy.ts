// Sentences used on more than one screen. Plain words, no blame, and the way forward.

/** Something the member did was refused or lost on the way, and the server gave no reason of its own. */
export const GENERIC_ERROR = "That did not go through. Nothing was lost. Please try again in a moment.";

/** An AI request that failed. Failed requests are given back, so it is true that nothing was counted. */
export const AI_FAILED = "That did not go through. Nothing was lost and it did not count against your allowance. Please try again in a moment.";

/** On every screen that saves without a Save button. */
export const AUTOSAVE_NOTE = "Your work is saved as you go. The word \"saved\" appears when it is done.";

/**
 * The line under an AI button: how long it takes, what it uses, and what happens to the text already there.
 * aiNote({ uses: { left: 3, one: "outline", many: "outlines" }, keeps: "Your current version is kept." })
 */
export function aiNote({ minutes = "about a minute", uses = null, keeps = null }: {
  minutes?: string;
  uses?: { left: number; one: string; many: string } | null;
  keeps?: string | null;
} = {}): string {
  const parts = [`Takes ${minutes}.`];
  if (uses && uses.left > 1) parts.push(`Uses 1 of your ${uses.left} remaining ${uses.many} this month.`);
  else if (uses && uses.left === 1) parts.push(`Uses your last ${uses.one} this month.`);
  if (keeps) parts.push(keeps);
  return parts.join(" ");
}
