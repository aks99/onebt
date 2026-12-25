// The member sections: one list and one match rule for the middleware (who is sent to log in) and the member
// layout (who sees "That page is not here"). They once disagreed (P1-L8): the middleware used a bare startsWith, so
// a mistyped address such as /meet or /findings looked like /me or /find and showed a login form.
export const MEMBER_SECTIONS = ["/today", "/journey", "/find", "/write", "/deliver", "/amplify", "/me", "/admin", "/curate", "/onboarding", "/reviews"] as const;

/** True for the section itself or anything under it (a slash after it), never for a longer word that starts the same way. */
export function isMemberPath(path: string): boolean {
  return MEMBER_SECTIONS.some((p) => path === p || path.startsWith(p + "/"));
}

/** Account screens that must open for a member who has no talk yet (P1-M3): they can pay, manage billing and set text size. */
export const NO_TALK_OK_SECTIONS = ["/me"] as const;
export function isNoTalkExempt(path: string): boolean {
  return NO_TALK_OK_SECTIONS.some((p) => path === p || path.startsWith(p + "/"));
}
