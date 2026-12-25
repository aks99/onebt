// A small in-memory stand-in for the Supabase client, shared by the recs-c tests. It keeps rows per table, understands
// the query shapes the Find actions use (select, insert, upsert with onConflict, update, delete, eq, in, not, is, gte,
// lte, count with head) and ignores the ones that only narrow a read (ilike, or, order, limit). The database's own
// rules are not repeated here, except the one the annual cycle needs: one application per event per cycle year.

type Row = Record<string, any>;
type Result = { data: any; error: { message: string; code?: string } | null; count?: number | null };

export function fakeDb(userId = "u1") {
  const store: Record<string, Row[]> = {};
  const rpcCalls: { name: string; args: any }[] = [];
  const rpcResults: Record<string, any | ((args: any) => any)> = {};
  const failures: Record<string, string> = {};
  let counter = 0;
  const copy = <T,>(v: T): T => (v === undefined ? v : JSON.parse(JSON.stringify(v)));
  const rows = (t: string) => (store[t] ??= []);

  function from(table: string) {
    const q = { op: "select" as "select" | "insert" | "upsert" | "update" | "delete", filters: [] as ((r: Row) => boolean)[], values: null as any, conflict: "", head: false, count: false };
    const run = (): Result => {
      const list = rows(table);
      if (failures[`${table}:${q.op}`]) return { data: null, error: { message: failures[`${table}:${q.op}`] } };
      const hit = () => list.filter((r) => q.filters.every((f) => f(r)));
      if (q.op === "insert" || q.op === "upsert") {
        const row: Row = { id: `${table}-${++counter}`, created_at: new Date().toISOString(), ...(table === "applications" ? { cycle_year: new Date().getUTCFullYear() } : {}), ...copy(q.values) };
        if (q.op === "upsert") {
          const keys = q.conflict.split(",").filter(Boolean);
          const same = list.find((r) => keys.length > 0 && keys.every((k) => r[k] === row[k]));
          if (same) { Object.assign(same, copy(q.values)); return { data: [copy(same)], error: null }; }
        }
        if (table === "applications" && list.some((r) => r.user_id === row.user_id && r.event_id && r.event_id === row.event_id && r.cycle_year === row.cycle_year)) {
          return { data: null, error: { message: "duplicate key value violates unique constraint applications_one_per_cycle", code: "23505" } };
        }
        list.push(row);
        return { data: [copy(row)], error: null };
      }
      if (q.op === "update") { const h = hit(); h.forEach((r) => Object.assign(r, copy(q.values))); return { data: copy(h), error: null }; }
      if (q.op === "delete") { for (let i = list.length - 1; i >= 0; i--) if (q.filters.every((f) => f(list[i]))) list.splice(i, 1); return { data: [], error: null }; }
      const h = hit();
      return { data: q.head ? null : copy(h), error: null, count: q.count ? h.length : null };
    };
    const one = () => { const r = run(); return Promise.resolve({ ...r, data: Array.isArray(r.data) ? r.data[0] ?? null : r.data }); };
    const b: any = {
      select: (_c?: string, o?: { count?: string; head?: boolean }) => { if (o?.count) q.count = true; if (o?.head) q.head = true; return b; },
      insert: (v: Row) => { q.op = "insert"; q.values = v; return b; },
      upsert: (v: Row, o?: { onConflict?: string }) => { q.op = "upsert"; q.values = v; q.conflict = o?.onConflict ?? ""; return b; },
      update: (v: Row) => { q.op = "update"; q.values = v; return b; },
      delete: () => { q.op = "delete"; return b; },
      eq: (k: string, v: unknown) => { q.filters.push((r) => r[k] === v); return b; },
      neq: (k: string, v: unknown) => { q.filters.push((r) => r[k] !== v); return b; },
      in: (k: string, vs: unknown[]) => { q.filters.push((r) => vs.includes(r[k])); return b; },
      not: (k: string, _op: string, v: unknown) => { q.filters.push((r) => (r[k] ?? null) !== v); return b; },
      is: (k: string, v: unknown) => { q.filters.push((r) => (r[k] ?? null) === v); return b; },
      gt: (k: string, v: any) => { q.filters.push((r) => r[k] > v); return b; },
      gte: (k: string, v: any) => { q.filters.push((r) => r[k] >= v); return b; },
      lte: (k: string, v: any) => { q.filters.push((r) => r[k] <= v); return b; },
      ilike: () => b, or: () => b, order: () => b, limit: () => b,
      maybeSingle: one, single: one,
      then: (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => Promise.resolve(run()).then(res, rej),
    };
    return b;
  }

  function rpc(name: string, args: any) {
    rpcCalls.push({ name, args: copy(args) });
    const r = rpcResults[name];
    const data = typeof r === "function" ? r(args) : r === undefined ? null : r;
    const result = { data: copy(data), error: null as null | { message: string } };
    const p: any = Promise.resolve(result);
    p.maybeSingle = () => Promise.resolve({ ...result, data: Array.isArray(result.data) ? result.data[0] ?? null : result.data });
    p.single = p.maybeSingle;
    return p;
  }

  const client = { from, rpc, auth: { getUser: async () => ({ data: { user: { id: userId } } }) } };
  return { client, store, rows, rpcCalls, rpcResults, failures };
}
