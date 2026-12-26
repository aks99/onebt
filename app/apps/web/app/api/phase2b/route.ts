import { NextResponse } from "next/server";
import { currentUser, supabaseServer } from "@/lib/supabase/server";
import * as v from "@/lib/phase2b/validators";
import { phase2Gate } from "@/lib/phase2-gate";
import { saveWhole } from "@/lib/whole-document";

export const runtime = "nodejs";
// Checked before the body is parsed. The database holds 512 KB a row (enforce_row_size), and quotes and line breaks take
// two characters in JSON, so a document that can be stored always fits in this.
const MAX_BODY_BYTES = 1024 * 1024;

const bad = (error: string, status = 400, message?: string) =>
  NextResponse.json({ error, ...(message ? { message } : {}) }, { status });
const success = (data: unknown) => NextResponse.json({ ok: true, data });

const features: Record<string, string> = {
  story_list: "story_extract", story_save: "story_extract", story_delete: "story_extract",
  title_get: "title_workshop", title_save: "title_workshop",
  interview_list: "interview_prep", interview_save: "interview_prep", interview_delete: "interview_prep",
  research_list: "event_intel", research_save: "event_intel", research_delete: "event_intel",
  stage_ladder_get: "stage_ladder", stage_ladder_save: "stage_ladder",
};

async function authorize(sb: Awaited<ReturnType<typeof supabaseServer>>, userId: string, talkId: string, kind: string) {
  if (kind !== "celebration_dismiss") {
    const gate = await phase2Gate(sb, userId, "phase2b");
    if (!gate.ok) return bad(gate.error, gate.status, "message" in gate ? gate.message : undefined);
  }
  if (Object.hasOwn(features, kind)) {
    const { data } = await sb.from("feature_flags").select("enabled").eq("key", features[kind]).maybeSingle();
    if (!data?.enabled) return bad("FEATURE_OFF", 404);
  }
  const { data } = await sb.from("talks").select("id").eq("id", talkId).eq("user_id", userId).maybeSingle();
  return data ? null : bad("NOT_FOUND", 404);
}

const reads: Record<string, string> = {
  story_list: "story_bank", title_get: "title_workshops", interview_list: "interview_preps",
  research_list: "organizer_research", one_sheet_get: "speaker_one_sheets",
  stage_ladder_get: "stage_ladder_plans", celebration_list: "celebration_dismissals",
};

export async function GET(req: Request) {
  const user = await currentUser();
  if (!user) return bad("UNAUTHENTICATED", 401);
  const params = new URL(req.url).searchParams;
  const kind = params.get("kind") ?? "";
  const talkId = params.get("talkId");
  if (!talkId) return bad("INVALID");
  const sb = await supabaseServer();
  const denied = await authorize(sb, user.id, talkId, kind);
  if (denied) return denied;
  if (!Object.hasOwn(reads, kind)) return bad("INVALID");
  const query = sb.from(reads[kind]).select("*").eq("talk_id", talkId).eq("user_id", user.id);
  const { data, error } = await (["story_list", "interview_list", "research_list"].includes(kind)
    ? query.order("created_at", { ascending: false }) : query);
  return error ? bad("LOAD_FAILED", 500) : success(data);
}

const deletes: Record<string, string> = {
  story_delete: "story_bank", interview_delete: "interview_preps", research_delete: "organizer_research",
};
const documents = {
  title_save: { table: "title_workshops", validate: v.validateTitleWorkshop },
  one_sheet_save: {
    table: "speaker_one_sheets",
    validate: (body: Record<string, unknown>) => {
      const content = v.validateOneSheet(body.content);
      return content && { content };
    },
  },
  stage_ladder_save: {
    table: "stage_ladder_plans",
    validate: (body: Record<string, unknown>) => {
      const steps = v.validateStageLadder(body);
      return steps && { steps };
    },
  },
};
const entries = {
  story_save: { table: "story_bank", validate: v.validateStoryBank },
  interview_save: { table: "interview_preps", validate: v.validateInterviewPrep },
  research_save: { table: "organizer_research", validate: v.validateOrganizerResearch },
};

function saveResponse(data: unknown, error: { code?: string; message: string } | null | undefined) {
  if (!error) return success(data);
  if (error.message.includes("ROW_TOO_LARGE")) return bad("ROW_TOO_LARGE", 413);
  if (error.message.includes("ROW_LIMIT_REACHED")) return bad("ROW_LIMIT_REACHED", 409);
  if (error.code === "42501" || /row-level security/i.test(error.message)) return bad("MEMBERSHIP_REQUIRED", 403);
  return bad("SAVE_FAILED");
}

export async function POST(req: Request) {
  const user = await currentUser();
  if (!user) return bad("UNAUTHENTICATED", 401);
  const raw = await req.text().catch(() => "");
  if (new TextEncoder().encode(raw).byteLength > MAX_BODY_BYTES) return bad("INPUT_TOO_LARGE", 413);
  let body: any;
  try { body = JSON.parse(raw); } catch { return bad("INVALID"); }
  if (!body || typeof body !== "object" || Array.isArray(body)) return bad("INVALID");
  const { kind, talkId, id, seen } = body;
  if (typeof kind !== "string" || typeof talkId !== "string") return bad("INVALID");
  const sb = await supabaseServer();
  const denied = await authorize(sb, user.id, talkId, kind);
  if (denied) return denied;
  const tooLong = v.overlongMessage(kind, body);
  if (tooLong) return bad("TOO_LONG", 400, tooLong);

  if (kind === "celebration_dismiss") {
    const milestone_key = v.validateMilestone(body.milestone_key);
    if (!milestone_key) return bad("INVALID");
    const { data, error } = await sb.from("celebration_dismissals").upsert({ user_id: user.id, talk_id: talkId, milestone_key }).select().single();
    return error ? bad("SAVE_FAILED") : success(data);
  }
  if (Object.hasOwn(deletes, kind)) {
    if (typeof id !== "string") return bad("INVALID");
    const { error } = await sb.from(deletes[kind]).delete().eq("id", id).eq("talk_id", talkId).eq("user_id", user.id);
    return error ? bad("DELETE_FAILED") : success({ id });
  }
  if (Object.hasOwn(documents, kind)) {
    const { table, validate } = documents[kind as keyof typeof documents];
    const fields = validate(body);
    if (!fields) return bad("INVALID");
    if (seen === undefined) return bad("DOCUMENT_CHANGED", 409);
    if (seen !== null && (typeof seen !== "string" || !seen)) return bad("INVALID");
    const result = await saveWhole(sb, table, user.id, talkId, seen, fields, "*");
    return result.conflict ? bad("DOCUMENT_CHANGED", 409) : saveResponse(result.data, result.error);
  }
  if (!Object.hasOwn(entries, kind)) return bad("INVALID");
  const { table, validate } = entries[kind as keyof typeof entries];
  const fields = validate(body);
  if (!fields) return bad("INVALID");
  const row: Record<string, unknown> = { ...fields, talk_id: talkId, user_id: user.id };
  const relation = sb.from(table);
  const write = id ? relation.update(row).eq("id", id).eq("talk_id", talkId).eq("user_id", user.id) : relation.insert(row);
  const { data, error } = await write.select().single();
  return saveResponse(data, error);
}
