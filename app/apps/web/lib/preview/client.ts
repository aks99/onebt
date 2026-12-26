import type { PreviewRole } from "./gate";
import { previewDataset, previewUser, type PreviewDataset } from "./data";

// An in-memory stand-in for the Supabase client, used only while a preview role is active.
//
// It answers reads from the sample data in ./data and never opens a connection: no session, no anon key and no
// service role key are needed, and nothing a preview visitor does can reach the real database. Writes (insert,
// update, upsert, delete and every function that is not a known read) change nothing and report success, so a
// screen can be clicked through without an error on every field. The banner says that nothing is saved.
//
// Only the parts of the query builder this app uses are modelled. A filter on a column the sample row does not
// carry (user_id on most rows, or a column of an embedded table) is treated as satisfied: the sample data already
// belongs to one member and one talk.

type Row = Record<string, unknown>;
type Result = { data: unknown; error: null | { message: string; code?: string }; count: number | null; status: number; statusText: string };
type Filter = (row: Row) => boolean;

const clone = <T,>(v: T): T => (v === undefined || v === null ? v : (JSON.parse(JSON.stringify(v)) as T));
const has = (row: Row, col: string) => !col.includes(".") && Object.prototype.hasOwnProperty.call(row, col);
const same = (a: unknown, b: unknown) => a === b || (a != null && b != null && String(a) === String(b));
function compare(a: unknown, b: unknown): number {
  if (typeof a === "number" && typeof b === "number") return a - b;
  return String(a).localeCompare(String(b));
}
function likePattern(pattern: string): RegExp {
  const escaped = pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/%/g, ".*").replace(/_/g, ".");
  return new RegExp(`^${escaped}$`, "i");
}

class PreviewQuery implements PromiseLike<Result> {
  private filters: Filter[] = [];
  private idFilter: { col: string; value: unknown } | null = null;
  private orders: { col: string; ascending: boolean; nullsFirst: boolean }[] = [];
  private max: number | null = null;
  private window: [number, number] | null = null;
  private one: "single" | "maybeSingle" | null = null;
  private wantCount = false;
  private headOnly = false;
  private write: null | { kind: "insert" | "update" | "upsert" | "delete"; values: unknown } = null;
  private returning = false;

  constructor(private readonly table: string | null, private readonly source: Row[] | null, private readonly scalar: unknown, private readonly fallbackColumns: string[]) {}

  // Reads.
  select(_columns?: string, options?: { count?: string; head?: boolean }) {
    if (this.write) this.returning = true;
    if (options?.count) this.wantCount = true;
    if (options?.head) this.headOnly = true;
    return this;
  }
  private where(col: string, test: (value: unknown) => boolean) {
    this.filters.push((row) => !has(row, col) || test(row[col]));
    return this;
  }
  eq(col: string, value: unknown) {
    // A detail page opened with an id that is not in the sample data shows the first sample row instead of a 404.
    if (this.fallbackColumns.includes(col) && !this.idFilter) { this.idFilter = { col, value }; return this; }
    return this.where(col, (v) => same(v, value));
  }
  neq(col: string, value: unknown) { return this.where(col, (v) => !same(v, value)); }
  in(col: string, values: unknown[]) { return this.where(col, (v) => (values ?? []).some((x) => same(v, x))); }
  is(col: string, value: unknown) { return this.where(col, (v) => (value === null ? v == null : v === value)); }
  gt(col: string, value: unknown) { return this.where(col, (v) => v != null && compare(v, value) > 0); }
  gte(col: string, value: unknown) { return this.where(col, (v) => v != null && compare(v, value) >= 0); }
  lt(col: string, value: unknown) { return this.where(col, (v) => v != null && compare(v, value) < 0); }
  lte(col: string, value: unknown) { return this.where(col, (v) => v != null && compare(v, value) <= 0); }
  like(col: string, pattern: string) { const re = likePattern(pattern); return this.where(col, (v) => typeof v === "string" && re.test(v)); }
  ilike(col: string, pattern: string) { return this.like(col, pattern); }
  not(col: string, op: string, value: unknown) {
    if (op === "is") return this.where(col, (v) => (value === null ? v != null : v !== value));
    if (op === "eq") return this.where(col, (v) => !same(v, value));
    if (op === "in") { const list = Array.isArray(value) ? value : String(value ?? "").replace(/^\(|\)$/g, "").split(","); return this.where(col, (v) => !list.some((x) => same(v, x))); }
    return this;
  }
  // PostgREST "or" expressions are not parsed: the sample rows are already the ones a screen should show.
  or(_expression: string) { return this; }
  match(query: Record<string, unknown>) { for (const [col, value] of Object.entries(query ?? {})) this.where(col, (v) => same(v, value)); return this; }
  order(col: string, options?: { ascending?: boolean; nullsFirst?: boolean }) {
    const ascending = options?.ascending !== false;
    this.orders.push({ col, ascending, nullsFirst: options?.nullsFirst ?? !ascending });
    return this;
  }
  limit(n: number) { this.max = n; return this; }
  range(from: number, to: number) { this.window = [from, to]; return this; }
  single() { this.one = "single"; return this; }
  maybeSingle() { this.one = "maybeSingle"; return this; }
  returns() { return this; }
  throwOnError() { return this; }
  abortSignal() { return this; }

  // Writes: remembered so the answer has the right shape, applied to nothing.
  // The options (onConflict, ignoreDuplicates, count) change nothing here, but a typed caller may pass them.
  insert(values: unknown, _options?: Record<string, unknown>) { this.write = { kind: "insert", values }; return this; }
  upsert(values: unknown, _options?: Record<string, unknown>) { this.write = { kind: "upsert", values }; return this; }
  update(values: unknown) { this.write = { kind: "update", values }; return this; }
  delete() { this.write = { kind: "delete", values: null }; return this; }

  private matching(): Row[] {
    let rows = (this.source ?? []).filter((row) => this.filters.every((f) => f(row)));
    if (this.idFilter) {
      const { col, value } = this.idFilter;
      const exact = rows.filter((row) => !has(row, col) || same(row[col], value));
      // Unknown id: every sample row of the first sample parent (the first row's value of that column).
      rows = exact.length || !rows.length ? exact : rows.filter((row) => same(row[col], rows[0][col]));
    }
    if (this.orders.length) {
      rows = [...rows].sort((a, b) => {
        for (const o of this.orders) {
          if (!has(a, o.col) && !has(b, o.col)) continue;
          const av = a[o.col], bv = b[o.col];
          if (av == null && bv == null) continue;
          if (av == null) return o.nullsFirst ? -1 : 1;
          if (bv == null) return o.nullsFirst ? 1 : -1;
          const c = compare(av, bv);
          if (c !== 0) return o.ascending ? c : -c;
        }
        return 0;
      });
    }
    return rows;
  }

  private run(): Result {
    const ok = (data: unknown, count: number | null = null): Result => ({ data: clone(data), error: null, count, status: 200, statusText: "OK" });
    const shape = (rows: Row[]): Result => {
      if (this.one) {
        if (rows.length === 0 && this.one === "single") return { data: null, error: { message: "No rows found", code: "PGRST116" }, count: null, status: 406, statusText: "Not Acceptable" };
        return ok(rows[0] ?? null);
      }
      return ok(rows);
    };

    if (this.write) {
      if (!this.returning) return ok(null);
      if (this.write.kind === "insert" || this.write.kind === "upsert") {
        const list = (Array.isArray(this.write.values) ? this.write.values : [this.write.values]) as Row[];
        return shape(list.map((v, i) => ({ id: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`, ...(v ?? {}) })));
      }
      const rows = this.matching();
      return shape(this.write.kind === "update" ? rows.map((r) => ({ ...r, ...((this.write?.values as Row) ?? {}) })) : rows);
    }

    // A function that returned one value (a number, a boolean, an object): hand it back as it is.
    if (this.source === null) {
      if (this.one && Array.isArray(this.scalar)) return shape(this.scalar as Row[]);
      return ok(this.scalar ?? null);
    }

    const all = this.matching();
    let rows = all;
    if (this.window) rows = rows.slice(this.window[0], this.window[1] + 1);
    if (this.max !== null) rows = rows.slice(0, this.max);
    const count = this.wantCount ? all.length : null;
    if (this.headOnly) return ok(null, count);
    const out = shape(rows);
    return { ...out, count };
  }

  then<A = Result, B = never>(onfulfilled?: ((value: Result) => A | PromiseLike<A>) | null, onrejected?: ((reason: unknown) => B | PromiseLike<B>) | null): PromiseLike<A | B> {
    let result: Result;
    try { result = this.run(); } catch (e) { return Promise.reject(e).then(onfulfilled, onrejected); }
    return Promise.resolve(result).then(onfulfilled, onrejected);
  }
}

// Detail pages look a record up by these columns. An unknown value falls back to the first sample record.
const FALLBACK_COLUMNS: Record<string, string[]> = {
  ideas: ["id"],
  idea_expansions: ["idea_id"],
  applications: ["id"],
  events: ["id"],
  catalogue_events: ["id"],
  tracked_catalogue_events: ["id"],
  application_calls: ["event_id"],
  event_topics: ["event_id"],
};

// Any other part of the client (storage, realtime, an auth method this file does not name) answers "nothing here"
// without throwing, so an unexpected call cannot take a preview page down.
function inert(): unknown {
  const fn = () => proxy;
  const proxy: unknown = new Proxy(fn, {
    get(_t, prop) {
      if (prop === "then") return (resolve: (v: unknown) => unknown) => Promise.resolve({ data: null, error: null }).then(resolve);
      return proxy;
    },
    apply() { return proxy; },
  });
  return proxy;
}

export interface PreviewClient {
  from(table: string): PreviewQuery;
  rpc(name: string, args?: Record<string, unknown>): PreviewQuery;
  auth: Record<string, (...args: unknown[]) => Promise<unknown>>;
}

/** The sample-data client for one preview role. */
export function previewClient(role: PreviewRole, data: PreviewDataset = previewDataset(role)): PreviewClient {
  const user = previewUser(role);
  const notInPreview = { message: "Not available in preview mode.", name: "AuthError", status: 400 };
  const auth = {
    getUser: async () => ({ data: { user: clone(user) }, error: null }),
    getSession: async () => ({ data: { session: null }, error: null }),
    signOut: async () => ({ error: null }),
    signInWithOtp: async () => ({ data: { user: null, session: null }, error: notInPreview }),
    exchangeCodeForSession: async () => ({ data: { user: null, session: null }, error: notInPreview }),
    verifyOtp: async () => ({ data: { user: null, session: null }, error: notInPreview }),
  };
  // Any other auth method answers "not available" instead of being undefined.
  const authProxy = new Proxy(auth as Record<string, (...args: unknown[]) => Promise<unknown>>, {
    get: (target, prop) => (typeof prop === "string" && prop in target ? target[prop] : async () => ({ data: null, error: notInPreview })),
  });
  const client = {
    from(table: string) {
      return new PreviewQuery(table, data.tables[table] ?? [], undefined, FALLBACK_COLUMNS[table] ?? []);
    },
    rpc(name: string, args: Record<string, unknown> = {}) {
      const handler = data.rpc[name];
      const value = handler ? handler(args) : null;
      // Functions that return rows can be filtered and narrowed like a table; the rest return their value.
      return Array.isArray(value) && value.every((v) => v && typeof v === "object")
        ? new PreviewQuery(null, value as Row[], undefined, [])
        : new PreviewQuery(null, null, value, []);
    },
    auth: authProxy,
  };
  return new Proxy(client, {
    get(target, prop, receiver) {
      if (prop in target) return Reflect.get(target, prop, receiver);
      if (prop === "then") return undefined; // the client itself is not a promise
      return inert();
    },
  }) as PreviewClient;
}
