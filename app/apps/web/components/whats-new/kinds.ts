// The kinds of update a member can note down, and the words shown for each item's state. Shared by the page, the inbox and the actions.
export type UpdateKind = "update" | "win" | "media" | "other";
export const UPDATE_KINDS: { kind: UpdateKind; label: string }[] = [
  { kind: "update", label: "Life update" },
  { kind: "win", label: "Win" },
  { kind: "media", label: "Media mention" },
  { kind: "other", label: "Other" },
];
export const isUpdateKind = (v: unknown): v is UpdateKind => UPDATE_KINDS.some((k) => k.kind === v);
export const kindLabel = (k: string) => UPDATE_KINDS.find((x) => x.kind === k)?.label ?? "Other";
export const STATUS_WORDS: Record<string, string> = { new: "New", drafted: "Drafted", saved: "In your Story Bank", archived: "Archived" };
export const UPDATE_BODY_MAX = 4000;
export const UPDATE_LINK_MAX = 500;
