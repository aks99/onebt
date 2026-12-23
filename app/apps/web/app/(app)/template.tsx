import { redirect } from "next/navigation";
import { headers } from "next/headers";
import { supabaseServer } from "@/lib/supabase/server";

const flagByPath: Record<string, string[]> = {
  "/write/stories": ["story_extract"],
  "/write/titles": ["title_workshop"],
  "/write/slides": ["slides_checklist"],
  "/find/interview-prep": ["interview_prep"],
  "/find/research": ["event_intel"],
  "/find/stage-ladder": ["stage_ladder"],
  "/amplify/clips": ["clip_plan", "quote_cards"],
  "/amplify/press-kit": ["press_kit"],
  "/amplify/pitches": ["article_pitches"],
  "/amplify/stats": ["talk_stats", "outcome_capture"],
};

// Templates remount during client navigation, so a disabled V2 route cannot remain visible in a stale tab.
export default async function AppTemplate({ children }: { children: React.ReactNode }) {
  const path = (await headers()).get("x-pathname") ?? "";
  const requiredFlags = flagByPath[path];
  if (requiredFlags) {
    const { data } = await (await supabaseServer()).from("feature_flags").select("key").eq("enabled", true).in("key", requiredFlags);
    if (!data?.length) redirect("/today");
  }
  return children;
}
