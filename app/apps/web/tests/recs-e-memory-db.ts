import type { SupabaseClient } from "@supabase/supabase-js";

// A small in-memory stand-in for the Supabase client: real rows, the filters the catalogue import uses, and rpc
// answers that tests can override per name. Shared by the recs-e catalogue tests.
type Row = Record<string, any>;
export function memoryDb(rpcAnswers: Record<string, (args: any) => unknown> = {}) {
  const tables: Record<string, Row[]> = { events: [], organizers: [], application_calls: [], crawler_runs: [], import_diffs: [], organizer_contacts: [] };
  let seq = 0;
  const builder = (name: string) => {
    const rows = (tables[name] ??= []);
    let op: "select" | "insert" | "update" | "upsert" | "delete" = "select";
    let payload: any; const filters: ((r: Row) => boolean)[] = []; let one = false; let returning = false;
    const q: any = {
      select: () => { if (op !== "select") returning = true; return q; },
      eq: (c: string, v: unknown) => { filters.push((r) => r[c] === v); return q; },
      in: (c: string, vs: unknown[]) => { const s = new Set(vs); filters.push((r) => s.has(r[c])); return q; },
      neq: (c: string, v: unknown) => { filters.push((r) => r[c] !== v); return q; },
      is: (c: string, v: unknown) => { filters.push((r) => (r[c] ?? null) === v); return q; },
      order: () => q, limit: () => q, range: () => q,
      single: () => { one = true; return q; }, maybeSingle: () => { one = true; return q; },
      insert: (p: any) => { op = "insert"; payload = p; return q; },
      update: (p: any) => { op = "update"; payload = p; return q; },
      upsert: (p: any) => { op = "upsert"; payload = p; return q; },
      delete: () => { op = "delete"; return q; },
      then: (resolve: any, reject: any) => Promise.resolve(run()).then(resolve, reject),
    };
    const run = () => {
      const matched = () => rows.filter((r) => filters.every((f) => f(r)));
      if (op === "insert" || op === "upsert") {
        const list = (Array.isArray(payload) ? payload : [payload]).map((p) => ({ id: p.id ?? `${name}-${++seq}`, ...p }));
        rows.push(...list);
        return { data: one ? list[0] : returning ? list : null, error: null };
      }
      if (op === "update") { const m = matched(); m.forEach((r) => Object.assign(r, payload)); return { data: one ? m[0] ?? null : returning ? m : null, error: null }; }
      if (op === "delete") { matched().forEach((r) => rows.splice(rows.indexOf(r), 1)); return { data: null, error: null }; }
      const m = matched();
      return { data: one ? m[0] ?? null : m, error: null };
    };
    return q;
  };
  const rpcLog: string[] = [];
  const db = {
    from: (name: string) => builder(name),
    rpc: async (name: string, args?: any) => { rpcLog.push(name); const own = rpcAnswers[name]; if (own) return own(args) as any; return { data: name === "begin_sheet_event_snapshot" ? true : name === "expire_events_missing" ? 0 : null, error: null }; },
  } as unknown as SupabaseClient;
  return { db, tables, rpcLog };
}

