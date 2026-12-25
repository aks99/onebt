"use server";
import { revalidatePath } from "next/cache";
import { currentUser, supabaseServer } from "@/lib/supabase/server";
import { isRealIsoDate } from "@/lib/pipeline/rules";
import type { ActionResult } from "@/app/(app)/find/idea-lab/actions";

// P2-M3: the date of the member's talk, set from the Journey for a talk that has an accepted event but no
// application (the onboarding path). set_talk_event_date writes the talk and, when there is one, the matching
// accepted application, so the two never disagree. An empty date clears it.
export async function setTalkEventDate(talkId: string, date: string | null): Promise<ActionResult> {
  const user = await currentUser();
  if (!user) return { ok: false, code: "NOT_AUTHENTICATED", message: "Sign in again to save this date." };
  const value = date && date.trim() ? date.trim() : null;
  if (value !== null && !isRealIsoDate(value)) return { ok: false, code: "INVALID", message: "That is not a real date. Pick the day from the calendar." };
  if (typeof talkId !== "string" || !talkId) return { ok: false, code: "INVALID", message: "That talk is not here." };
  const sb = await supabaseServer();
  const { error } = await sb.rpc("set_talk_event_date", { p_talk: talkId, p_date: value });
  if (error) return { ok: false, code: "SAVE_FAILED", message: "Could not save the date. Try again." };
  for (const path of ["/journey", "/today", "/find/applications"]) revalidatePath(path);
  return { ok: true };
}
