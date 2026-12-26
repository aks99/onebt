import { supabaseAdmin } from "@/lib/supabase/admin";
import { subjectHash, underLimit } from "@/lib/security/rateLimit";
import { MAX_PAGES_PER_CHECK, fetchTalkLink, newRequestBudget, safeFetchPages } from "@/lib/security/safeFetch";
import { hasTemplatePlaceholder } from "./sentences";
import { VISIBILITY_CHECK_LIMIT, limitMessage } from "./limits";
import { validateLinks, type Links, type PageFetch, type RowLike, type TalkFetch } from "./visibility";

// The server side of "Check my pages" (plan 5.5, owner decision 5A). It lives in lib/ because the limiter needs the
// service client, which never appears in app/. Two rules are kept here and nowhere else: the addresses fetched are the
// stored ones, checked again, never the ones a call carries, and the member's count is spent before the first read.

type Sb = { from: (t: string) => any }; // eslint-disable-line @typescript-eslint/no-explicit-any
type Fail = { ok: false; code: string; message: string };

export const VISIBILITY_COLUMNS = "talk_id, links, automated, self_audit, pillars, score, review, checked_at, history, updated_at";

/** One read of the member's row. A failed read is an error, never "nothing saved yet". */
export async function readVisibilityRow(sb: Sb, talkId: string, userId: string): Promise<{ ok: true; row: (RowLike & { updated_at: string }) | null } | { ok: false }> {
  try {
    const { data, error } = await sb.from("visibility_checks").select(VISIBILITY_COLUMNS).eq("talk_id", talkId).eq("user_id", userId).maybeSingle();
    return error ? { ok: false } : { ok: true, row: (data as (RowLike & { updated_at: string }) | null) ?? null };
  } catch { return { ok: false }; }
}

export interface Context { name: string | null; ideaSentence: string | null; promise: string | null; priorStage: boolean; bioSaved: boolean }
const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);

/** What the checks compare against, read from the member's own saved rows. Any failed read fails the whole thing. */
export async function readContext(sb: Sb, userId: string, talkId: string): Promise<{ ok: true; ctx: Context } | { ok: false }> {
  try {
    const [profile, ideas, sentences, pack, sheet, stage] = await Promise.all([
      sb.from("profiles").select("display_name").eq("user_id", userId).maybeSingle(),
      sb.from("ideas").select("throughline, status").eq("talk_id", talkId).eq("user_id", userId).neq("status", "archived").order("updated_at", { ascending: false }),
      sb.from("talk_sentences").select("key, sentence, complete").eq("talk_id", talkId),
      sb.from("pitch_packs").select("fields").eq("talk_id", talkId).order("version", { ascending: false }).limit(1).maybeSingle(),
      sb.from("speaker_one_sheets").select("content").eq("talk_id", talkId).maybeSingle(),
      sb.from("prior_stages").select("id").eq("user_id", userId).limit(1),
    ]);
    for (const r of [profile, ideas, sentences, pack, sheet, stage]) if (r.error) return { ok: false };
    const idea = ((ideas.data as { throughline?: string; status?: string }[] | null) ?? []);
    const chosen = idea.find((i) => i.status === "locked" && text(i.throughline)) ?? idea.find((i) => text(i.throughline));
    const rows = ((sentences.data as { key: string; sentence: string; complete: boolean }[] | null) ?? []);
    const done = (k: string) => {
      const sentence = text(rows.find((r) => r.key === k && r.complete === true)?.sentence);
      return sentence && !hasTemplatePlaceholder(sentence) ? sentence : null;
    };
    const fields = ((pack.data as { fields?: Record<string, unknown> } | null)?.fields ?? {}) as Record<string, unknown>;
    const sheetBio = text(((sheet.data as { content?: Record<string, unknown> } | null)?.content ?? {}).bio);
    return {
      ok: true,
      ctx: {
        name: text((profile.data as { display_name?: string } | null)?.display_name), ideaSentence: text(chosen?.throughline), promise: done("promise"),
        priorStage: Array.isArray(stage.data) && stage.data.length > 0, bioSaved: !!(done("bio") || text(fields.bio_150) || text(fields.bio_250) || sheetBio),
      },
    };
  } catch { return { ok: false }; }
}

/** Suggestions for the links form. A failed read only means no suggestion. */
export async function readSuggestions(sb: Sb, talkId: string): Promise<{ contactWebsite: unknown; packLinks: unknown }> {
  try {
    const [sheet, pack] = await Promise.all([
      sb.from("speaker_one_sheets").select("content").eq("talk_id", talkId).maybeSingle(),
      sb.from("pitch_packs").select("fields").eq("talk_id", talkId).order("version", { ascending: false }).limit(1).maybeSingle(),
    ]);
    return { contactWebsite: (sheet.data as { content?: Record<string, unknown> } | null)?.content?.contact_website ?? "", packLinks: (pack.data as { fields?: Record<string, unknown> } | null)?.fields?.links ?? "" };
  } catch { return { contactWebsite: "", packLinks: "" }; }
}

/**
 * The limit, then the reads. Nothing is fetched when the stored links do not pass again, when the limiter refuses or
 * when it cannot be reached. LinkedIn cannot get here: validateLinks refuses it. At most MAX_PAGES_PER_CHECK
 * requests, redirects and the talk link included.
 */
export async function fetchForCheck(userId: string, stored: Links): Promise<{ ok: true; pages: PageFetch[]; talk: TalkFetch | null } | Fail> {
  const again = validateLinks(stored);
  if (!again.ok) return { ok: false, code: "BAD_LINKS", message: `${again.message} Fix it and save your links again.` };
  const links = again.links;
  const pageUrls = [links.website, ...links.pages].filter(Boolean).slice(0, Math.max(0, MAX_PAGES_PER_CHECK - (links.talk ? 1 : 0)));
  if (!pageUrls.length && !links.talk) return { ok: false, code: "NO_LINKS", message: "Save a link first, then check." };
  try {
    if (!(await underLimit(supabaseAdmin(), VISIBILITY_CHECK_LIMIT.bucket, subjectHash(userId), VISIBILITY_CHECK_LIMIT.rule)))
      return { ok: false, code: "RATE_LIMITED", message: limitMessage(VISIBILITY_CHECK_LIMIT.rule) };
  } catch { return { ok: false, code: "TRY_AGAIN", message: "We could not check that just now. Nothing was read. Try again." }; }
  // One count for the whole check. The talk link is asked for first, so redirects of the website cannot use up its turn.
  const requests = newRequestBudget();
  const talkRead = links.talk ? fetchTalkLink(links.talk, requests) : Promise.resolve(null);
  const [pages, talk] = await Promise.all([pageUrls.length ? safeFetchPages(pageUrls, requests) : Promise.resolve([]), talkRead]);
  return { ok: true, pages, talk };
}
