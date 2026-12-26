// The curator's duplicates list is a list of pairs, and "Keep both" is a decision about one pair (Codex audit,
// finding 22). A decided pair is stored in event_dedup_decisions with its two events in a fixed order; the list
// leaves out exactly those pairs and nothing else.

export interface PairDecision { event_a: string; event_b: string }

/** One key for a pair, whichever of its two events comes first. */
export function pairKey(a: string, b: string): string {
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}

/** The candidate pairs no curator has decided yet. */
export function undecidedPairs<T extends { id: string; candidate_id: string }>(rows: T[], decisions: readonly PairDecision[]): T[] {
  const decided = new Set(decisions.map((d) => pairKey(String(d.event_a), String(d.event_b))));
  return rows.filter((r) => !decided.has(pairKey(String(r.id), String(r.candidate_id))));
}
