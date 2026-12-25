"use server";
import { revalidatePath } from "next/cache";
import { activePreviewRole } from "@/lib/preview/server";
import { PREVIEW_AI_MESSAGE, attemptToken, complianceNotice } from "@/lib/ai/server";
import { GENERIC_ERROR } from "@/lib/ui/copy";
import type { ActionResult } from "@/app/(app)/find/idea-lab/actions";
import { memberForAction } from "@/lib/workspace/access";
import { runMemberGeneration } from "@/lib/workspace/generate";
import { fetchForCheck, readContext, readVisibilityRow } from "@/lib/workspace/visibilityCheck";
import {
  appendHistory, basisMark, canReview, evaluatePages, hasEvidence, linksEqual, readAnswers, readAutomated, readLinks, readReview, reviewFindings,
  scoreVisibility, toSnapshot, validateLinks, hasLinks, type Snapshot, type RowLike,
} from "@/lib/workspace/visibility";

// The Speaker Visibility Score (plan 5.5, owner decision 5A). Our system reads only the addresses the member saved
// here: their own website, up to 3 more pages of it, one talk link. Pillars and score are always recomputed on the
// server from the stored checks and answers. Every save reads the row, changes its own columns and writes them back
// only if the row is still as it was read (3 tries), so two quick saves of different things cannot undo each other.

type Fail = { ok: false; code: string; message: string };
const fail = (code: string, message: string): Fail => ({ ok: false, code, message });
const BAD_INPUT = fail("BAD_INPUT", "That did not look right. Reload the page and try again.");
const TRY_AGAIN = fail("TRY_AGAIN", GENERIC_ERROR);
const LOAD_FAILED = fail("TRY_AGAIN", "We could not load your Visibility Score just now. Nothing was changed. Try again.");
const CONFLICT = fail("CONFLICT", "Another tab just changed this page. Reload it and try again.");

type Member = Extract<Awaited<ReturnType<typeof memberForAction>>, { ok: true }>;
type Row = RowLike & { updated_at: string };
type Patch = Record<string, unknown>;
const bump = () => { for (const p of ["/journey/visibility", "/today", "/journey"]) revalidatePath(p); };

/** Read, build the change from the row just read, write it only if the row is unchanged. Up to 3 tries. */
async function mutate(m: Member, talkId: string, build: (row: Row | null) => Patch | Fail): Promise<ActionResult<{ snapshot: Snapshot }>> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const read = await readVisibilityRow(m.sb, talkId, m.userId);
    if (!read.ok) return LOAD_FAILED;
    const row = read.row;
    const patch = build(row);
    if ("ok" in patch && patch.ok === false) return patch as Fail;
    if (!row) {
      const { data, error } = await m.sb.from("visibility_checks").insert({ talk_id: talkId, user_id: m.userId, links: {}, automated: {}, self_audit: {}, pillars: {}, history: [], ...patch }).select("talk_id, updated_at");
      if (error) { if ((error as { code?: string }).code === "23505") continue; return fail("SAVE_FAILED", "That could not be saved. Nothing was lost. Try again."); }
      if (!Array.isArray(data) || !data.length) return fail("SAVE_FAILED", "That could not be saved. Nothing was lost. Try again.");
      bump();
      return { ok: true, data: { snapshot: toSnapshot({ links: {}, automated: {}, self_audit: {}, history: [], ...patch, updated_at: data[0].updated_at }) } };
    }
    const { data, error } = await m.sb.from("visibility_checks").update(patch).eq("talk_id", talkId).eq("user_id", m.userId).eq("updated_at", row.updated_at).select("talk_id, updated_at");
    if (error) return fail("SAVE_FAILED", "That could not be saved. Nothing was lost. Try again.");
    if (Array.isArray(data) && data.length) {
      bump();
      return { ok: true, data: { snapshot: toSnapshot({ ...row, ...patch, updated_at: data[0].updated_at }) } };
    }
  }
  return CONFLICT;
}

/** Pillars and score for a row about to be written. The score stays null until a check or an answer exists. */
function scoreOf(automated: unknown, selfAudit: unknown): Patch {
  const s = scoreVisibility(automated, selfAudit);
  return { pillars: s.pillars, score: hasEvidence(automated, selfAudit) ? s.score : null };
}

export async function saveVisibilityLinks(talkId: string, links: unknown): Promise<ActionResult<{ snapshot: Snapshot }>> {
  try {
    const m = await memberForAction(talkId);
    if (!m.ok) return m;
    const clean = validateLinks(links);
    if (!clean.ok) return fail("BAD_LINKS", clean.message);
    return await mutate(m, talkId, (row) => {
      const changed = !linksEqual(readLinks(row?.links), clean.links);
      // Results of the old addresses must not keep counting: they are dropped and the score is worked out again.
      if (changed && row && readAutomated(row.automated)) return { links: clean.links, automated: {}, checked_at: null, ...scoreOf({}, row.self_audit) };
      return { links: clean.links, ...scoreOf(row?.automated, row?.self_audit) };
    });
  } catch { return TRY_AGAIN; }
}

export async function saveSelfAudit(talkId: string, answers: unknown): Promise<ActionResult<{ snapshot: Snapshot }>> {
  try {
    const m = await memberForAction(talkId);
    if (!m.ok) return m;
    if (typeof answers !== "object" || answers === null || Array.isArray(answers)) return BAD_INPUT;
    const given = readAnswers(answers);
    if (!Object.keys(given).length) return BAD_INPUT;
    // Only the answers sent are changed; the ones already stored stay, so a quick second answer cannot undo the first.
    return await mutate(m, talkId, (row) => {
      const merged = { ...readAnswers(row?.self_audit), ...given };
      return { self_audit: merged, ...scoreOf(row?.automated, merged) };
    });
  } catch { return TRY_AGAIN; }
}

export async function runVisibilityChecks(talkId: string): Promise<ActionResult<{ snapshot: Snapshot }>> {
  try {
    // First, before anything is read or counted.
    if (await activePreviewRole()) return fail("PREVIEW_READ_ONLY", PREVIEW_AI_MESSAGE);
    const m = await memberForAction(talkId);
    if (!m.ok) return m;
    const read = await readVisibilityRow(m.sb, talkId, m.userId);
    if (!read.ok) return LOAD_FAILED;
    const stored = readLinks(read.row?.links);
    if (!hasLinks(stored)) return fail("NO_LINKS", "Save your website or a talk link first, then press Check my pages.");
    const again = validateLinks(stored);
    if (!again.ok) return fail("BAD_LINKS", `${again.message} Fix it and save your links again.`);
    const context = await readContext(m.sb, m.userId, talkId);
    if (!context.ok) return LOAD_FAILED;

    const fetched = await fetchForCheck(m.userId, again.links);
    if (!fetched.ok) return fetched;
    const automated = evaluatePages({ name: context.ctx.name, ideaSentence: context.ctx.ideaSentence, pages: fetched.pages, talk: fetched.talk, workspace: { priorStage: context.ctx.priorStage, bioSaved: context.ctx.bioSaved } });
    const at = new Date().toISOString();
    const saved = await mutate(m, talkId, (row) => {
      // The member changed the addresses while we were reading: those results belong to the old ones.
      if (!linksEqual(readLinks(row?.links), again.links)) return fail("LINKS_CHANGED", "Your links changed while we were checking. Press Check my pages again.");
      const s = scoreVisibility(automated, row?.self_audit);
      return { automated, pillars: s.pillars, score: s.score, checked_at: at, history: appendHistory(row?.history, at, s.score) };
    });
    if (!saved.ok && (saved.code === "SAVE_FAILED" || saved.code === "CONFLICT")) return fail(saved.code, "We read your pages but could not save the result. Press Check my pages again.");
    return saved;
  } catch { return TRY_AGAIN; }
}

export async function reviewVisibility(talkId: string): Promise<ActionResult<{ snapshot: Snapshot; notice: string | null }>> {
  try {
    const m = await memberForAction(talkId);
    if (!m.ok) return m;
    const read = await readVisibilityRow(m.sb, talkId, m.userId);
    if (!read.ok) return LOAD_FAILED;
    const row = read.row;
    if (!row || !canReview(row.automated, row.self_audit)) return fail("NOT_READY", "Check your pages first, or answer at least 6 of the questions. There is nothing to read yet.");
    const context = await readContext(m.sb, m.userId, talkId);
    if (!context.ok) return LOAD_FAILED;

    const scored = scoreVisibility(row.automated, row.self_audit);
    const findings = reviewFindings(row.automated, row.self_audit, scored);
    // Page titles and descriptions are untrusted: they travel as data inside the findings, capped, and are shown as plain text only.
    const r = await runMemberGeneration<{ headline?: unknown; pillars?: unknown; fixes?: unknown }>("visibility_review", {
      talkId, attempt: attemptToken(["visibility_review", findings]), idempotencyKey: `visibility:${talkId}`,
      vars: { name: context.ctx.name ?? "", idea_sentence: context.ctx.ideaSentence ?? "", promise: context.ctx.promise ?? "", findings_json: JSON.stringify(findings) },
    });
    if (!r.ok) return { ok: false, code: r.code, message: r.message, detail: r.detail };

    const out = r.result.output ?? {};
    const at = new Date().toISOString();
    const checkedAt = typeof row.checked_at === "string" ? row.checked_at : null;
    const answered = Object.keys(readAnswers(row.self_audit)).length;
    const candidate = { headline: typeof out.headline === "string" ? out.headline.trim() : "", pillars: out.pillars, fixes: out.fixes, at, based_on: { mark: basisMark(checkedAt, row.self_audit), checked_at: checkedAt, answered } };
    const review = readReview(candidate);
    // The headline and the four parts are checked before the charge (lib/ai/outputChecks.ts); an answer with no fixes is still shown.
    if (!review?.headline) return fail("BAD_OUTPUT", "The answer could not be read. Change an answer or check your pages again, then ask once more.");

    // Only the review column is written: the score is never touched here.
    const { data, error } = await m.sb.from("visibility_checks").update({ review: { headline: review.headline, pillars: review.pillars, fixes: review.fixes, at, based_on: candidate.based_on } })
      .eq("talk_id", talkId).eq("user_id", m.userId).select("talk_id, updated_at");
    if (error || !Array.isArray(data) || !data.length) return fail("SAVE_FAILED", "The read was written but could not be saved. Press the button again: the same findings are not charged twice.");
    bump();
    return { ok: true, data: { snapshot: toSnapshot({ ...row, review: { ...candidate, headline: review.headline, pillars: review.pillars, fixes: review.fixes }, updated_at: data[0].updated_at }), notice: complianceNotice(r.result) } };
  } catch { return TRY_AGAIN; }
}
