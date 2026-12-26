import { readableValue } from "@/lib/dates";

// Readable words for the admin screens. The database and the prompt registry keep their internal keys
// ("spark", "idea_scorecard", "set_plan"); staff read the same names members see, with the key kept nearby
// where it is needed to find the thing in the registry or the database.

const sentence = (key: string) => { const s = key.replace(/[._]+/g, " ").trim(); return s ? s.charAt(0).toUpperCase() + s.slice(1) : ""; };

// --- plans ------------------------------------------------------------------------------------------
// "spark" is the internal name of the free plan; members only ever see "Free".
const PLAN: Record<string, string> = { spark: "Free", founding: "Founding Member", regular: "Member", member: "Member", curator: "Curator", public: "Public (no account)" };
export const planLabel = (plan: string | null | undefined) => PLAN[plan ?? "spark"] ?? sentence(String(plan));

// --- AI actions --------------------------------------------------------------------------------------
const AI_ACTION: Record<string, string> = {
  linter: "Copy linter", idea_generator: "Idea generator", idea_scorecard: "Idea scorecard", idea_expansion: "Idea expansion", throughline_refine: "Throughline refine",
  brief_completeness: "Idea Brief completeness check", prior_stages_framing: "Prior Stages framing check", experience_summary: "Experience summary",
  readiness_review: "Application readiness review", script_rubric: "Script rubric", pitch_pack: "Pitch Pack", personalization: "Pitch personalization",
  outline: "Outline draft", script_section: "Script section draft", editing_pass: "Editing pass", factcheck: "Fact-check", beat_map: "Beat map",
  run_log_summary: "Run log summary", clip_plan: "Clip plan", launch_copy: "Launch copy", upload_pack: "Upload pack", launch_plan: "Launch plan",
  bio_updater: "Bio updater", event_tagging: "Event topic tagging", idea_test: "Public idea test", quote_carousel: "Quote carousel",
  article_pitches: "Article pitches", story_extract: "Story extract", title_workshop: "Title workshop", interview_feedback: "Interview feedback", stage_ladder: "Stage ladder",
};
export const aiActionLabel = (key: string) => AI_ACTION[key] ?? sentence(key);

const GATE: Record<string, string> = {
  idea_locked: "idea locked", brief_minimum: "Idea Brief saved (500 characters)", outline_final: "outline finalized", script_locked: "script locked",
  dossier_min_300: "dossier of 300 characters", research_step_complete: "research step complete", organizer_ai_policy: "organizer drafting rule checked",
};
export const gateLabel = (key: string) => GATE[key] ?? key.replace(/_/g, " ");

// --- audit log ---------------------------------------------------------------------------------------
const AUDIT_ACTION: Record<string, string> = {
  set_role: "Changed role or access", set_plan: "Changed plan", grant_extension: "Granted the 100-applications extension", set_flag: "Switched a feature flag",
  activate_prompt: "Activated a prompt version", review_fulfilled: "Marked a review as delivered",
  "event.verify": "Verified an event", "event.merge": "Merged duplicate events",
  "idea.lock": "Locked an idea", "idea.unlock": "Unlocked an idea", "script.lock": "Locked a script", "script.unlock": "Unlocked a script",
  organizer_claim_approved: "Approved an organizer claim", organizer_claim_rejected: "Rejected an organizer claim",
  plan_purchased: "Plan purchased", duplicate_checkout_refunded: "Refunded a duplicate checkout",
  duplicate_checkout_plan_restored: "Restored the plan after a duplicate checkout", duplicate_checkout_plan_unreconciled: "Duplicate checkout needs a manual check",
};
export const auditActionLabel = (action: string) => AUDIT_ACTION[action] ?? sentence(action);

const RESOURCE: Record<string, string> = {
  user: "Member", membership: "Membership", feature_flag: "Feature flag", prompt_version: "Prompt version", review: "Review", event: "Event",
  idea: "Idea", script: "Script", script_version: "Script version", organizer_claim: "Organizer claim", billing: "Billing",
};
export const resourceTypeLabel = (type: string) => RESOURCE[type] ?? sentence(type);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: unknown): v is string => typeof v === "string" && UUID.test(v);
/** First eight characters of an id, enough to tell two rows apart; the full id stays in the hover title. */
export const shortId = (id: string) => (isUuid(id) ? id.slice(0, 8) : id);

/** Names the page looked up for the ids in the log: members by user id, events by id, and the owner of an idea, script or review. */
export interface AuditNames { users: Record<string, string>; events: Record<string, string>; owners: Record<string, string> }

export interface AuditRow { action: string; resource_type: string; resource_id: string | null; details: Record<string, unknown> | null }

/** "Membership · ash@example.com". Falls back to the short id when the name is not known (a deleted member, say). */
export function auditResource(r: Pick<AuditRow, "resource_type" | "resource_id">, names: AuditNames): { text: string; id: string | null } {
  const type = resourceTypeLabel(r.resource_type); const id = r.resource_id;
  if (!id) return { text: type, id: null };
  if (r.resource_type === "user" || r.resource_type === "membership") return { text: `${type} · ${names.users[id] ?? `id ${shortId(id)}`}`, id };
  if (r.resource_type === "event") return { text: `${type} · ${names.events[id] ?? `id ${shortId(id)}`}`, id };
  if (r.resource_type === "prompt_version") { const [key, ...v] = id.split("."); return { text: `${type} · ${aiActionLabel(key)}${v.length ? ` ${v.join(".")}` : ""}`, id: null }; }
  if (r.resource_type === "feature_flag") return { text: `${type} · ${id.replace(/_/g, " ")}`, id: null };
  if (names.owners[id]) return { text: `${type} of ${names.owners[id]}`, id };
  if (names.events[id]) return { text: `${type} · ${names.events[id]}`, id };
  return { text: isUuid(id) ? `${type} · id ${shortId(id)}` : `${type} · ${id}`, id: isUuid(id) ? id : null };
}

const DETAIL_KEY: Record<string, string> = {
  role: "role", access: "access", plan: "plan", period: "billing period", founding: "founding price", ends_at: "ends", note: "note", until: "until",
  ready_applications: "ready applications", enabled: "state", override_reason: "override reason", reason: "reason", status: "call status", deadline: "deadline",
  duplicate: "merged duplicate", reviewer_id: "delivered by", event_id: "event", fields: "fields", userId: "member", user_id: "member", tier: "plan", addon: "add-on",
};

/** The details of one audit row as short "label: value" pairs. Empty values are left out; ids become names where known. */
export function auditDetails(details: Record<string, unknown> | null | undefined, names: AuditNames): { label: string; value: string }[] {
  const out: { label: string; value: string }[] = [];
  for (const [k, v] of Object.entries(details ?? {})) {
    if (v === null || v === undefined || v === "" || (Array.isArray(v) && v.length === 0)) continue;
    const label = DETAIL_KEY[k] ?? k.replace(/_/g, " ");
    let value: string;
    if (k === "enabled") value = v ? "on" : "off";
    else if (typeof v === "boolean") value = v ? "yes" : "no";
    else if (k === "plan" || k === "tier") value = planLabel(String(v));
    else if (k === "period") value = String(v).replace(/_/g, " ");
    else if (isUuid(v)) value = names.users[v] ?? names.events[v] ?? names.owners[v] ?? `id ${shortId(v)}`;
    else if (Array.isArray(v)) value = v.map((x) => (typeof x === "string" ? x.replace(/_/g, " ") : JSON.stringify(x))).join(", ");
    else value = typeof v === "string" ? readableValue(v.trim()) : readableValue(v);
    out.push({ label, value });
  }
  return out;
}

/** Every id in the log that the page should try to name, grouped by where to look it up. */
export function auditLookups(rows: AuditRow[]): { users: string[]; events: string[]; ideas: string[]; scripts: string[]; scriptVersions: string[]; reviews: string[]; claims: string[] } {
  const sets = { users: new Set<string>(), events: new Set<string>(), ideas: new Set<string>(), scripts: new Set<string>(), scriptVersions: new Set<string>(), reviews: new Set<string>(), claims: new Set<string>() };
  const byType: Record<string, Set<string>> = { user: sets.users, membership: sets.users, event: sets.events, idea: sets.ideas, script: sets.scripts, script_version: sets.scriptVersions, review: sets.reviews, organizer_claim: sets.claims };
  for (const r of rows) {
    if (isUuid(r.resource_id)) byType[r.resource_type]?.add(r.resource_id);
    for (const [k, v] of Object.entries(r.details ?? {})) {
      if (!isUuid(v)) continue;
      if (k === "duplicate" || k === "event_id") sets.events.add(v); else sets.users.add(v);
    }
  }
  return Object.fromEntries(Object.entries(sets).map(([k, s]) => [k, [...s]])) as any;
}
