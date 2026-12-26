import type { PipelineStatus } from "@onebigtalk/ui";

// One plain sentence for where an application stands. The first three are the "Step N of 3" path of the detail page.
export function applicationStepText(status: PipelineStatus | string): string {
  switch (status) {
    case "planned": case "researching": return "You are on Step 1 of 3: research the event";
    case "drafting": return "You are on Step 2 of 3: write your answers";
    case "ready": return "You are on Step 3 of 3: submit on the organizer's form";
    case "applied": case "follow_up_due": return "Sent. Waiting to hear.";
    case "interview": return "Interview stage.";
    case "accepted": return "Accepted.";
    case "declined": return "Declined.";
    case "reapply": return "Reapply next cycle.";
    case "withdrawn": return "Withdrawn.";
    default: return "";
  }
}
