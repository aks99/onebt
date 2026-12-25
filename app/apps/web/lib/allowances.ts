import { supabaseServer } from "@/lib/supabase/server";

// Member-facing allowances in plain words (blueprint 10.3). Credits are never shown.
export interface AllowanceView { key: string; label: string; used: number; allowed: number }
export function currentPeriodStart(now = new Date()) {
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}-01`;
}

// What my_allowances() returns, and what the current month's allowances row holds (the same column names).
export interface AllowanceSnapshot {
  period_start?: string; resets_at?: string | null;
  idea_batches_allowed: number; idea_batches_used: number;
  tailored_applications_allowed: number; tailored_applications_used: number;
  outlines_allowed: number; outlines_used: number;
  script_drafts_allowed: number; script_drafts_used: number;
  editing_passes_allowed: number; editing_passes_used: number;
}

/** What is left of one allowance, or null when no row could be read (the screen then says nothing about a number). */
export function allowanceLeft(snap: AllowanceSnapshot | null, key: "idea_batches" | "tailored_applications" | "outlines" | "script_drafts" | "editing_passes"): number | null {
  if (!snap) return null;
  return Math.max(0, Number(snap[`${key}_allowed`]) - Number(snap[`${key}_used`]));
}

// P2-M7: the one reader for every screen that shows allowances. my_allowances() brings the current month's row up to
// date from the plan first (a new month has no row until the first use, and a free member's row still held trial
// numbers). If that call fails, the current month's row is read as it is: never the newest row of any month, which on
// the 1st is last month's.
export async function readAllowanceSnapshot(userId: string): Promise<{ snap: AllowanceSnapshot | null; freePlan: boolean }> {
  const sb = await supabaseServer();
  try {
    const { data, error } = await sb.rpc("my_allowances");
    const obj = Array.isArray(data) ? data[0] : data;
    if (!error && obj && typeof obj === "object") return { snap: obj as AllowanceSnapshot, freePlan: (obj as { free_plan?: unknown }).free_plan === true };
  } catch { /* fall through to the table */ }
  const { data } = await sb.from("allowances").select("*").eq("user_id", userId).eq("period_start", currentPeriodStart()).maybeSingle();
  return { snap: (data as AllowanceSnapshot | null) ?? null, freePlan: false };
}

export function resetsOnText(snap: Pick<AllowanceSnapshot, "resets_at"> | null) {
  return snap?.resets_at ? new Date(snap.resets_at).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" }) : "";
}

export function allowanceRows(data: AllowanceSnapshot | null): AllowanceView[] {
  return data ? [
    { key: "idea_batch", label: "Sets of ideas", used: data.idea_batches_used, allowed: data.idea_batches_allowed },
    { key: "tailored_application", label: "Tailored applications", used: data.tailored_applications_used, allowed: data.tailored_applications_allowed },
    { key: "outline", label: "Outlines", used: data.outlines_used, allowed: data.outlines_allowed },
    { key: "script_draft", label: "Script drafts", used: data.script_drafts_used, allowed: data.script_drafts_allowed },
    { key: "editing_pass", label: "Editing passes", used: data.editing_passes_used, allowed: data.editing_passes_allowed },
  ] : [];
}

export async function readAllowances(userId: string) {
  const { snap, freePlan } = await readAllowanceSnapshot(userId);
  return { rows: allowanceRows(snap), resetsOn: resetsOnText(snap), freePlan, snap };
}
