// currentTalk throws TalkLoadError (code TRY_AGAIN) when the read fails, and returns null only when there really is no
// talk. Server actions that need the talk turn that error into one plain answer. Matched by name so a test double of
// lib/talks does not have to export the class.
export const TALK_TRY_AGAIN = { ok: false as const, code: "TRY_AGAIN", message: "We could not load your talk just now. Nothing was sent or charged. Try again." };
export const isTalkLoadError = (e: unknown): boolean => e instanceof Error && e.name === "TalkLoadError";
