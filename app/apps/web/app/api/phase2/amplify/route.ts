import { NextResponse } from "next/server";
import { currentUser, supabaseServer } from "@/lib/supabase/server";
import { officialVideoUrl } from "@/lib/amplify/rules";
import { isAllowedHttpsUrl, normalizePressKit, validateClipPlan } from "@/lib/amplify/phase2";
import { phase2Gate } from "@/lib/phase2-gate";

export const runtime = "nodejs";
const MAX_BODY_BYTES = 256 * 1024;
const fail = (error: string, status = 400, message?: string) => NextResponse.json({ error, ...(message ? { message } : {}) }, { status });
// Saves of the four whole-document tools check the row has not changed since this screen last saw it. `seen` is the
// updated_at text exactly as the database gave it (microseconds, so it is never put through Date). null: this screen
// loaded no row, so only an insert may win. undefined: a tab opened before this check existed, which still upserts.
async function saveWhole(db: Awaited<ReturnType<typeof supabaseServer>>, table: string, userId: string, talkId: string, seen: unknown, fields: Record<string, unknown>): Promise<{ stamp?: string; conflict?: boolean; error?: unknown }> {
  if (seen !== undefined && seen !== null && typeof seen !== "string") return { error: "INVALID_SEEN" };
  if (seen === undefined) { const { data, error } = await db.from(table).upsert({ user_id: userId, talk_id: talkId, ...fields }).select("updated_at").maybeSingle(); return { stamp: data?.updated_at, error }; }
  if (seen === null) { const { data, error } = await db.from(table).insert({ user_id: userId, talk_id: talkId, ...fields }).select("updated_at").maybeSingle(); return error?.code === "23505" ? { conflict: true } : { stamp: data?.updated_at, error }; }
  const { data, error } = await db.from(table).update(fields).eq("talk_id", talkId).eq("user_id", userId).eq("updated_at", seen).select("updated_at").maybeSingle();
  return error ? { error } : data ? { stamp: data.updated_at } : { conflict: true };
}
export async function GET(req: Request) {
  const user = await currentUser(); if (!user) return fail("UNAUTHENTICATED", 401);
  const u = new URL(req.url), resource = u.searchParams.get("resource"), talkId = u.searchParams.get("talkId"), db = await supabaseServer();
  if (resource !== "ui_mode") { const gate = await phase2Gate(db, user.id, "phase2_amplify"); if (!gate.ok) return fail(gate.error, gate.status, "message" in gate ? gate.message : undefined); }
  const featureFor: Record<string, string> = { clip_plan: "clip_plan", quote_kit: "quote_cards", press_kit: "press_kit", talk_stat: "talk_stats", pitch_article: "article_pitches", slides_checklist: "slides_checklist", cohort_stats: "cohort_stats" };
  const feature = featureFor[resource ?? ""];
  if (feature) { const { data } = await db.from("feature_flags").select("enabled").eq("key", feature).maybeSingle(); if (!data?.enabled) return fail("FEATURE_OFF", 404); }
  if (resource === "cohort_stats") { const { data, error } = await db.rpc("cohort_stats_summary"); return error ? fail("LOAD_FAILED") : NextResponse.json({ data }); }
  if (!talkId) return fail("TALK_REQUIRED");
  const table: Record<string, string> = { clip_plan: "clip_plans", quote_kit: "quote_kits", press_kit: "press_kits", pitch_article: "pitch_articles", slides_checklist: "slides_checklists" };
  if (resource === "talk_stat") { const { data, error } = await db.from("talk_stats").select("*").eq("talk_id", talkId).order("on_date"); return error ? fail("LOAD_FAILED") : NextResponse.json({ data }); }
  const t = table[resource ?? ""]; if (!t) return fail("UNKNOWN_RESOURCE");
  let query = db.from(t).select("*").eq("talk_id", talkId);
  if (resource === "clip_plan") query = query.order("created_at", { ascending: false }).order("id", { ascending: false }).limit(1);
  const { data, error } = await query.maybeSingle(); return error ? fail("LOAD_FAILED") : NextResponse.json({ data });
}
export async function POST(req: Request) {
  const user = await currentUser(); if (!user) return fail("UNAUTHENTICATED", 401);
  const raw = await req.text(); if (new TextEncoder().encode(raw).byteLength > MAX_BODY_BYTES) return fail("INPUT_TOO_LARGE", 413);
  let b: any; try { b = JSON.parse(raw); } catch { return fail("INVALID_JSON"); }
  const { resource, talkId, payload } = b ?? {};
  if (typeof resource !== "string" || !payload || typeof payload !== "object" || Array.isArray(payload)) return fail("INVALID");
  const db = await supabaseServer();
  if (resource !== "ui_mode") { const gate = await phase2Gate(db, user.id, "phase2_amplify"); if (!gate.ok) return fail(gate.error, gate.status, "message" in gate ? gate.message : undefined); }
  const featureFor: Record<string, string> = { clip_plan: "clip_plan", quote_kit: "quote_cards", press_kit: "press_kit", talk_stat: "talk_stats", pitch_article: "article_pitches", slides_checklist: "slides_checklist", outcome: "outcome_capture" };
  const feature = featureFor[resource];
  if (feature) { const { data } = await db.from("feature_flags").select("enabled").eq("key", feature).maybeSingle(); if (!data?.enabled) return fail("FEATURE_OFF", 404); }
  if (resource === "ui_mode") { if (!["guided", "expert"].includes(payload.mode)) return fail("INVALID_MODE"); const { data, error } = await db.from("profiles").update({ ui_mode: payload.mode }).eq("user_id", user.id).select("user_id").maybeSingle(); return error || !data ? fail("SAVE_FAILED") : NextResponse.json({ ok: true, mode: payload.mode }); }
  if (!talkId) return fail("TALK_REQUIRED");
  const { data: talk } = await db.from("talks").select("id, publication, published_url").eq("id", talkId).eq("user_id", user.id).maybeSingle(); if (!talk) return fail("NOT_FOUND", 404);
  let result: any, error: any, stamp: string | undefined;
  switch (resource) {
    case "clip_plan": {
      if (!validateClipPlan(payload.clips)) return fail("INVALID_CLIPS_OR_DURATION_OVER_60");
      // A talk has one clip plan, edited in place (ASTRA-33). Every save used to add a row, and the 50-row limit then
      // refused any further edit, even after clearing. Only the first save for a talk inserts.
      const latest = await db.from("clip_plans").select("id, revision, clips").eq("talk_id", talkId).eq("user_id", user.id)
        .order("created_at", { ascending: false }).order("id", { ascending: false }).limit(1).maybeSingle();
      if (latest.error) return fail("SAVE_FAILED");
      if (!latest.data) {
        if (!payload.clips.length) return NextResponse.json({ ok: true, id: null, revision: null, clips: [] });
        // The editor believed it was changing a saved plan, and that plan is gone.
        if (payload.plan_id != null) return fail("CLIP_PLAN_CHANGED", 409);
        ({ data: result, error } = await db.from("clip_plans").insert({ user_id: user.id, talk_id: talkId, clips: payload.clips }).select("id,revision,clips").single());
        // A talk has one clip plan in the database too (unique index, migration 34). Another tab saved the first
        // plan between the read above and this insert: this editor has not seen that plan, so it is told, and
        // nothing of the other tab's is replaced (Codex audit, finding 18).
        if (error?.code === "23505") return fail("CLIP_PLAN_CHANGED", 409);
        break;
      }
      // Clearing a plan that is already empty changes nothing, whichever revision the editor holds.
      if (!payload.clips.length && !latest.data.clips?.length) return NextResponse.json({ ok: true, id: latest.data.id, revision: latest.data.revision, clips: [] });
      // Only the plan this editor loaded may be changed, at the revision it showed. Another tab may have saved since.
      if (latest.data.id !== payload.plan_id || latest.data.revision !== payload.revision) return fail("CLIP_PLAN_CHANGED", 409);
      ({ data: result, error } = await db.from("clip_plans").update({ clips: payload.clips }).eq("id", latest.data.id).eq("revision", latest.data.revision)
        .eq("user_id", user.id).select("id,revision,clips").maybeSingle());
      if (!error && !result) return fail("CLIP_PLAN_CHANGED", 409);
      break;
    }
    case "quote_kit": { const w = await saveWhole(db, "quote_kits", user.id, talkId, payload.seen, { quotes: Array.isArray(payload.quotes) ? payload.quotes : [], carousel: Array.isArray(payload.carousel) ? payload.carousel : [] }); if (w.conflict) return fail("KIT_CHANGED", 409); error = w.error; stamp = w.stamp; break; }
    case "press_kit": { const content = normalizePressKit(payload.content); if (content) content.official_video_url = officialVideoUrl(talk) ?? ""; if (!content || (content.contact_website && !isAllowedHttpsUrl(content.contact_website, true))) return fail("INVALID_PRESS_KIT"); const w = await saveWhole(db, "press_kits", user.id, talkId, payload.seen, { content }); if (w.conflict) return fail("KIT_CHANGED", 409); error = w.error; stamp = w.stamp; break; }
    case "talk_stat": {
      // Older clients sent the stats source as published_url.
      const sourceUrl = payload.source_url === undefined ? payload.published_url : payload.source_url;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(payload.on_date) || ![payload.views, payload.likes, payload.comments].every(v => v == null || (Number.isInteger(v) && v >= 0)) || !isAllowedHttpsUrl(sourceUrl, true)) return fail("INVALID_TALK_STAT");
      ({ error } = await db.from("talk_stats").upsert({
        talk_id: talkId, on_date: payload.on_date, views: payload.views ?? null, likes: payload.likes ?? null, comments: payload.comments ?? null,
        ...(sourceUrl === undefined ? {} : { source_url: sourceUrl || null }),
      }, { onConflict: "talk_id,on_date" }));
      break;
    }
    case "talk_stat_delete": if (typeof payload.on_date !== "string") return fail("INVALID"); { ({ data: result, error } = await db.from("talk_stats").delete().eq("talk_id", talkId).eq("on_date", payload.on_date).select("on_date")); if (!error && !result?.length) return fail("NOT_FOUND", 404); break; }
    case "pitch_article": { const w = await saveWhole(db, "pitch_articles", user.id, talkId, payload.seen, { article_title: typeof payload.article_title === "string" ? payload.article_title : "", article_body: typeof payload.article_body === "string" ? payload.article_body : "", podcast_pitches: Array.isArray(payload.podcast_pitches) ? payload.podcast_pitches : [] }); if (w.conflict) return fail("KIT_CHANGED", 409); error = w.error; stamp = w.stamp; break; }
    case "outcome": {
      const kinds = ["inquiry", "booking", "fee_change", "press", "book_note"];
      if (!kinds.includes(payload.kind) || !(payload.amount_cents == null || (Number.isInteger(payload.amount_cents) && payload.amount_cents >= 0)) || typeof payload.note !== "string" || typeof payload.consent_to_share !== "boolean") return fail("INVALID_OUTCOME");
      ({ data: result, error } = await db.from("outcomes").insert({ user_id: user.id, talk_id: talkId, kind: payload.kind, note: payload.note, amount_cents: payload.amount_cents ?? null, consent_to_share: payload.consent_to_share, occurred_at: payload.occurred_at ?? null }).select("*").single()); break;
    }
    case "outcome_delete": if (typeof payload.id !== "string") return fail("INVALID"); { ({ data: result, error } = await db.from("outcomes").delete().eq("id", payload.id).eq("user_id", user.id).eq("talk_id", talkId).select("id")); if (!error && !result?.length) return fail("NOT_FOUND", 404); break; }
    case "slides_checklist": { const w = await saveWhole(db, "slides_checklists", user.id, talkId, payload.seen, { items: Array.isArray(payload.items) ? payload.items : [], notes: typeof payload.notes === "string" ? payload.notes : "" }); if (w.conflict) return fail("KIT_CHANGED", 409); error = w.error; stamp = w.stamp; break; }
    default: return fail("UNKNOWN_RESOURCE");
  }
  if (error) return fail("SAVE_FAILED");
  return NextResponse.json(resource === "clip_plan" ? { ok: true, ...result } : resource === "outcome" ? { ok: true, id: result.id, row: result } : { ok: true, ...(stamp ? { updated_at: stamp } : {}) });
}
