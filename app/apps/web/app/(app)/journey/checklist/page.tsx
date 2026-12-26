import { redirect } from "next/navigation";
import { currentUser } from "@/lib/supabase/server";
import { currentTalk, loadJourneyState } from "@/lib/talks";
import { computeJourney, nextBestAction } from "@/lib/journey/recommender";
import { STAGE_PLAIN } from "@/lib/journey/progress";
import { buildChecklist } from "@/lib/journey/checklist";
import { ChecklistSheet } from "@/components/journey/ChecklistSheet";

export const dynamic = "force-dynamic";

// B3: the seven steps on one printable page, ticked from the member's saved work. With no talk (a staff account or
// the admin preview) it is the same list with every box empty, not a redirect.
export default async function ChecklistPage() {
  const user = await currentUser();
  if (!user) redirect("/login?next=/journey/checklist");
  const talk = await currentTalk(user.id);
  const state = talk ? await loadJourneyState(user.id, talk) : null;
  // Progress that could not be read is never shown as "nothing done": the boxes stay empty and the sheet says so.
  const input = state && !state.hadError ? state.input : null;
  const stages = input ? computeJourney(input) : null;
  const steps = buildChecklist(input, stages);
  const action = input ? nextBestAction(input) : null;
  // P1-L1: the headline comes from the same boxes the sheet draws, so "All 7 steps are done" can never sit above an open one.
  const open = steps.find((s) => !s.done);
  const here = open ? { number: open.number, plain: STAGE_PLAIN[open.stage] } : null;
  return (
    <ChecklistSheet
      steps={steps}
      today={new Date().toISOString().slice(0, 10)}
      started={!!talk}
      loadError={!!state?.hadError}
      here={here}
      next={open && action ? { title: action.title, minutes: action.minutes } : null}
    />
  );
}
