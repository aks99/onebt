// Two tabs, one Idea Brief (A2-H1). `base` is what this tab last knew the server held, `mine` is what this tab wants
// to save and `theirs` is what the server holds now. Question by question:
//   I did not change it since my base      -> the other tab's text
//   only I changed it                      -> my text
//   both of us changed it, differently     -> a clash: my text stays on screen and the member chooses
export function mergeBriefAnswers(base: Record<string, string>, mine: Record<string, string>, theirs: Record<string, string>): { merged: Record<string, string>; clashes: string[] } {
  const merged: Record<string, string> = {};
  const clashes: string[] = [];
  const keys = new Set([...Object.keys(base), ...Object.keys(mine), ...Object.keys(theirs)]);
  for (const k of keys) {
    const b = base[k] ?? "", m = mine[k] ?? "", t = theirs[k] ?? "";
    if (m === b) merged[k] = t;
    else if (t === b || t === m) merged[k] = m;
    else { merged[k] = m; clashes.push(k); }
  }
  return { merged, clashes };
}

// A comparison key for a set of answers that does not depend on the order the database returns them in.
export function answersSignature(keys: readonly string[], answers: Record<string, string> | null | undefined): string {
  return JSON.stringify(keys.map((k) => answers?.[k] ?? ""));
}
