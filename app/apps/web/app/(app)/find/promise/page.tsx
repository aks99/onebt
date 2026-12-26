import { MembersOnly } from "@/components/workspace/MembersOnly";
import { PromiseBuilder } from "@/components/promise/PromiseBuilder";
import { openWorkspaceScreen } from "@/lib/workspace/access";
import { hasTemplatePlaceholder, TEMPLATES, SENTENCE_KEYS } from "@/lib/workspace/sentences";
import type { SentenceRow } from "@/lib/workspace/types";

export const dynamic = "force-dynamic";
// The page hosts server actions that call the generation service.
export const maxDuration = 60;

const SHOWN = ["promise", "divergent", "party"] as const;

export default async function PromisePage() {
  const { talk, sb, access, plan } = await openWorkspaceScreen("/find/promise");
  // A failed read is not "nothing saved": an empty builder would overwrite the member's sentences on the next save.
  const { data, error } = await sb.from("talk_sentences").select("talk_id, key, parts, sentence, mode, source, complete, updated_at").eq("talk_id", talk.id).limit(6);
  if (error) throw new Error("Your saved sentences could not be read.");
  const rows = ((data as SentenceRow[] | null) ?? []).filter((r) => (SENTENCE_KEYS as string[]).includes(r.key));
  if (!access) {
    const mine = rows.filter((r) => (SHOWN as readonly string[]).includes(r.key) && r.sentence.trim());
    return (
      <MembersOnly title="Speaker Promise" plan={plan}
        lead="Write the one sentence that says who you help and what changes for them, then the line that sets your talk apart."
        points={["Fill-in blanks that never leave you with a blank page", "A line that sets your talk apart from most talks on the topic", "The answer you give at a party in ten seconds"]}>
        {mine.map((r) => (
          <section key={r.key} className="paper flex flex-col gap-1 rounded-[var(--radius)] border border-[var(--border)] p-3">
            <h2 className="t-label">{TEMPLATES[r.key].label}</h2>
            <p className="t-editor-body [overflow-wrap:anywhere]">{r.sentence}</p>
          </section>
        ))}
      </MembersOnly>
    );
  }
  const saved = Object.fromEntries(rows.map((r) => [r.key, { parts: r.parts ?? {}, sentence: r.sentence, mode: r.mode, source: r.source, complete: r.complete && !hasTemplatePlaceholder(r.sentence) }]));
  return (
    <div className="flex flex-col gap-4">
      <h1 className="t-page-title">Speaker Promise</h1>
      <p className="t-lede">Three short sentences that say what your talk is for. Fill the blanks or write them your own way.</p>
      <PromiseBuilder talkId={talk.id} wpm={talk.target_wpm ?? null} saved={saved} />
    </div>
  );
}
