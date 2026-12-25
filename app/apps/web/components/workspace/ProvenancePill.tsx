import type { FieldSource } from "@/lib/workspace/types";

// Whose words are in a box. Our system's drafts and polished text read the same, because the member did not write them.
export function ProvenancePill({ source }: { source: FieldSource }) {
  return (
    <span data-provenance={source} className="inline-block rounded-full border border-[var(--border-strong)] px-2 py-0.5 t-metadata text-[var(--text-secondary)]">
      {source === "member" ? "Your edit" : "From OneBigTalk"}
    </span>
  );
}
