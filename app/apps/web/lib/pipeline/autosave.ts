// P2-L8: timed autosave for fields that are saved one at a time (application answers, research notes, notes, the
// pitch video kit). Plain TypeScript with no React, so the rules are tested without a browser.
//
// The rules that keep it from fighting the conflict handling the saves already have:
//  * one save in flight per field: a field is never saved twice at once, so a second save can never carry an
//    `expected` value that the first has not confirmed yet;
//  * the text typed while a save is on its way is sent after it, as the latest value, and only if it differs from
//    what the server confirmed;
//  * a refused save (another tab changed it, the draft limit) is not retried by itself: the next edit, or leaving the
//    field, tries again, so a refusal never turns into a loop.
// `settled` is the last value the server confirmed (or the value the page started from). The caller's save function
// reads its own "expected" from that confirmed value at the moment it is called.

// `stored` is what the server says it kept, when it says. A field counts as saved only for that text (A2-M9): if the
// server kept something else (or refused), the typed text stays on screen as not saved, and is not retried by itself.
export type SaveOutcome = { ok: boolean; stored?: string };
export interface AutosaveOptions {
  delayMs?: number;
  save: (key: string, value: string) => Promise<SaveOutcome>;
  onChange?: () => void;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (t: unknown) => void;
}
interface Field { latest: string; settled: string; timer: unknown; inflight: boolean; failed: string | null }

export class FieldAutosave {
  private fields = new Map<string, Field>();
  private idle = new Map<string, (() => void)[]>();
  readonly delayMs: number;
  constructor(private o: AutosaveOptions) { this.delayMs = o.delayMs ?? 1500; }

  private field(key: string, baseline: string): Field {
    let f = this.fields.get(key);
    if (!f) { f = { latest: baseline, settled: baseline, timer: null, inflight: false, failed: null }; this.fields.set(key, f); }
    return f;
  }
  /** The member typed. `baseline` is what the server last confirmed for this field (used while nothing is pending). */
  change(key: string, value: string, baseline: string): void {
    const f = this.field(key, baseline);
    if (!f.inflight && f.timer === null && f.latest === f.settled) f.settled = baseline;
    f.latest = value; f.failed = null;
    this.clear(f);
    if (value === f.settled) { this.o.onChange?.(); return; }
    f.timer = (this.o.setTimer ?? setTimeout)(() => { f.timer = null; void this.run(key); }, this.delayMs);
    this.o.onChange?.();
  }
  /** Save this field now (leaving the field). A refusal earlier does not stop an explicit try. */
  flush(key: string): Promise<void> {
    const f = this.fields.get(key);
    if (!f) return Promise.resolve();
    this.clear(f); f.failed = null;
    return this.run(key);
  }
  flushAll(): Promise<void> { return Promise.all([...this.fields.keys()].map((k) => this.flush(k))).then(() => undefined); }
  /** Something typed is not saved yet: waiting, on its way, or refused. */
  dirty(): boolean { for (const f of this.fields.values()) if (f.inflight || f.timer !== null || f.latest !== f.settled) return true; return false; }
  failed(): boolean { for (const f of this.fields.values()) if (f.failed !== null && f.failed === f.latest) return true; return false; }
  saving(): boolean { for (const f of this.fields.values()) if (f.inflight) return true; return false; }
  /** The server confirmed a value that was saved some other way. */
  confirmed(key: string, value: string): void { const f = this.fields.get(key); if (f && !f.inflight && f.latest === f.settled) { f.settled = value; f.latest = value; } }
  dispose(): void { for (const f of this.fields.values()) this.clear(f); }

  private clear(f: Field) { if (f.timer !== null) { (this.o.clearTimer ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>)))(f.timer); f.timer = null; } }

  private async run(key: string): Promise<void> {
    const f = this.fields.get(key);
    if (!f) return;
    if (f.inflight) return new Promise<void>((res) => { (this.idle.get(key) ?? this.idle.set(key, []).get(key)!).push(res); });
    f.inflight = true; this.o.onChange?.();
    try {
      for (;;) {
        const sent = f.latest;
        if (sent === f.settled || f.failed === sent) break;
        let ok = false, stored: string | undefined;
        try { const r = await this.o.save(key, sent); ok = r.ok; stored = r.stored; } catch { ok = false; }
        if (ok && stored !== undefined && stored !== sent) { f.settled = stored; f.failed = sent; }
        else if (ok) f.settled = sent; else f.failed = sent;
        // Typed again while that save ran: the newest text goes next, from the value last confirmed. That is a new
        // edit, so it is tried after a refusal too.
        if (f.latest === sent) break;
      }
    } finally {
      f.inflight = false;
      for (const res of this.idle.get(key) ?? []) res();
      this.idle.delete(key);
      this.o.onChange?.();
    }
  }
}
