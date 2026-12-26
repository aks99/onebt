import { Fragment } from "react";
import Link from "next/link";
import { Card, cx } from "@onebigtalk/ui";
import { requireCurator } from "@/lib/roles";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { activePreviewRole, orPreview } from "@/lib/preview/server";
import { PreviewStaffOnly } from "@/components/preview/PreviewBanner";
import { loadServiceAccount } from "@/lib/catalogue/sheets";
import { undecidedPairs, type PairDecision } from "@/lib/catalogue/dedup";
import { DedupPanel, DiffPanel, OrganizersPanel, SourcesPanel, TagsPanel, TicketsPanel, VerifyPanel, type DedupRow, type DiffRow, type OrganizerRow, type TagRow, type TicketRow, type VerifyRow } from "@/components/curate/CuratorControls";

import { readableDateTime, readableValue, runLabel } from "@/lib/dates";
import { isRejectedRun, reconciliationOf, reconciliationText } from "@/lib/catalogue/import";
import { ORGANIZER_PAGE_SIZE, pageNumber, searchPattern } from "@/lib/catalogue/search";
import { CURATE_PAGE_SIZE, loadOrganizerPage, requestSearchFilter } from "@/lib/catalogue/organizers";
import { ClaimsQueue } from "@/components/curate/ClaimsQueue";
import { ErrorNote } from "@/components/ui/ErrorNote";

export const dynamic = "force-dynamic";

const TABS = [["sources", "Sources"], ["runs", "Import runs"], ["diff", "Diff"], ["verify", "Verify"], ["dedup", "Dedup"], ["organizers", "Organizers"], ["tickets", "Tickets"], ["claims", "Claims"], ["tags", "Tags"]] as const;
type Tab = typeof TABS[number][0];

// S8.3 Curator Console: turn the owner's sheet and crawler files into a verified catalogue. Role-gated
// (curator or admin); the service role reads here because curators see across members' interest counts only
// as numbers, never as names. Tabs are URL state so each one is linkable and the page stays light on phones.
export default async function CuratePage({ searchParams }: { searchParams: Promise<{ tab?: string; run?: string; q?: string; page?: string }> }) {
  const preview = await activePreviewRole();
  if (preview && preview !== "admin") return <PreviewStaffOnly role={preview} area="The Curator Console" needs="curators and admins" />;
  await requireCurator();
  const sp = await searchParams;
  const tab = (TABS.some(([k]) => k === sp.tab) ? sp.tab : "sources") as Tab;
  const db = await orPreview(supabaseAdmin);
  const [
    { data: source, error: sourceErr },
    { data: runs, error: runsErr },
    { data: counts, error: countsErr },
    { count: pendingCount, error: pendingErr },
    { count: queueCount, error: queueErr },
    { count: ticketCount, error: ticketErr },
  ] = await Promise.all([
    db.from("import_sources").select("*").eq("kind", "google_sheet").order("created_at", { ascending: false }).limit(1).maybeSingle(),
    db.from("crawler_runs").select("*").order("started_at", { ascending: false }).limit(12),
    db.from("public_counts").select("*").maybeSingle(),
    db.from("import_diffs").select("id", { count: "exact", head: true }).eq("status", "pending"),
    db.from("verify_queue").select("id", { count: "exact", head: true }),
    db.from("event_reports").select("id", { count: "exact", head: true }).eq("status", "open"),
  ]);
  const loadProblems = [
    sourceErr ? "import source" : null,
    runsErr ? "import runs" : null,
    countsErr ? "open-call count" : null,
    pendingErr ? "pending diff count" : null,
    queueErr ? "verify queue count" : null,
    ticketErr ? "ticket count" : null,
  ].filter((x): x is string => !!x);
  const badge: Partial<Record<Tab, number | null>> = { diff: pendingCount, verify: queueCount, tickets: ticketCount };
  // "The latest run" is the latest one that imported something. Runs recorded for a rejected upload (a wrong header
  // row, nothing imported) stay in the list, marked as rejected, but never stand in for the last real run.
  const latest = (runs ?? []).find((r) => !isRejectedRun(r)) ?? null;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div><h1 className="t-page-title">Curator Console</h1><p className="t-compact text-[var(--text-secondary)]">{counts?.open_calls ?? 0} open calls published to members. The app never crawls; it reads what you maintain.</p></div>
        <Link href="/find/events" className="inline-flex min-h-11 items-center t-compact underline">See the Event Finder as a member</Link>
      </div>
      {loadProblems.length > 0 && (
        <ErrorNote>Could not load: {loadProblems.join(", ")}. Refresh to try again.</ErrorNote>
      )}
      <nav aria-label="Console tabs" className="-mx-4 overflow-x-auto px-4 [scrollbar-width:none]">
        <ul className="flex gap-1">
          {TABS.map(([k, label]) => (
            <li key={k} className="shrink-0"><Link href={`/curate?tab=${k}`} aria-current={tab === k ? "page" : undefined} className={cx("flex h-10 items-center gap-1 rounded-[var(--radius)] px-3 t-compact", tab === k ? "bg-[var(--surface-2)] font-medium" : "hover:bg-[var(--surface-2)]")}>{label}{badge[k] ? <span className="rounded-full bg-[var(--accent-solid)] px-1.5 text-[11px] text-[var(--accent-foreground)] tabular">{badge[k]}</span> : null}</Link></li>
          ))}
        </ul>
      </nav>

      {/* A no-login preview never reads the real service account: it shows the sample source's address, or none. */}
      {tab === "sources" && <SourcesPanel source={source as any} serviceAccountEmail={(preview ? null : loadServiceAccount()?.client_email) ?? source?.service_account_email ?? null} />}

      {tab === "runs" && (
        <Card className="flex flex-col gap-2">
          <h2 className="t-section">Import runs</h2>
          {!runs?.length ? <p className="t-compact text-[var(--text-secondary)]">Connect the Google Sheet or import the first crawler run.</p> : (
            <div className="overflow-x-auto"><table className="w-full t-compact"><thead><tr className="text-left text-[var(--text-muted)]"><th className="py-1 pr-3">Run</th><th className="pr-3">Kind</th><th className="pr-3 tabular">Total</th><th className="pr-3 tabular">New</th><th className="pr-3 tabular">Changed</th><th className="pr-3 tabular">Unchanged</th><th className="pr-3 tabular">Expired</th><th className="pr-3 tabular">Errors</th><th>Diff</th></tr></thead>
              <tbody>{runs.map((r) => { const rec = reconciliationOf(r); return (<Fragment key={r.id}><tr className="border-t border-[var(--border-subtle)]"><td className="py-1 pr-3">{readableDateTime(r.started_at)}{runLabel(r.run_label) ? ` · ${runLabel(r.run_label)}` : ""}</td><td className="pr-3">{r.kind === "google_sheet" ? "sheet" : "upload"}{isRejectedRun(r) ? " · rejected, nothing imported" : ""}</td><td className="pr-3 tabular">{r.rows_total}</td><td className="pr-3 tabular">{r.rows_new}</td><td className="pr-3 tabular">{r.rows_changed}</td><td className="pr-3 tabular">{r.rows_unchanged}</td><td className="pr-3 tabular">{r.rows_expired}</td><td className="pr-3 tabular">{r.rows_error}</td><td><Link className="inline-flex min-h-11 items-center underline" href={`/curate?tab=diff&run=${r.id}`} aria-label={`Open the changes from the run started ${readableDateTime(r.started_at)}`}>open</Link></td></tr>
                <tr><td colSpan={9} className="pb-2 text-[var(--text-secondary)]">{isRejectedRun(r) ? "Nothing was imported." : rec ? reconciliationText(rec) : "No summary was kept for this run. The counts above are all that was recorded."}</td></tr></Fragment>); })}</tbody></table></div>
          )}
          {latest?.report && ((latest.report as any).problems?.length > 0 || (latest.report as any).columnProblems?.length > 0) && (
            <details className="t-compact"><summary className="cursor-pointer py-3">Problems in the latest run</summary>
              <ul className="list-disc pl-5">{((latest.report as any).columnProblems ?? []).map((p: string, i: number) => <li key={`c${i}`}>{p}</li>)}{((latest.report as any).problems ?? []).slice(0, 50).map((p: any, i: number) => <li key={i}>row {p.row} ({p.key}): {p.problem}</li>)}</ul></details>
          )}
          {(((latest?.report as any)?.ignoredColumns?.length ?? 0) > 0 || ((latest?.report as any)?.notes?.length ?? 0) > 0) && (
            <details className="t-compact"><summary className="cursor-pointer py-3">Notes from the latest run (nothing was skipped because of these)</summary>
              <ul className="list-disc pl-5">{((latest!.report as any).ignoredColumns ?? []).map((p: string, i: number) => <li key={`i${i}`}>{p}</li>)}{((latest!.report as any).notes ?? []).slice(0, 50).map((p: string, i: number) => <li key={`n${i}`}>{p}</li>)}</ul></details>
          )}
          {((latest?.report as any)?.incomplete?.length ?? 0) > 0 && (
            <ErrorNote>The latest run is only partly finished: {((latest!.report as any).incomplete as string[]).join("; ")}. Run the sync again.</ErrorNote>
          )}
          {((latest?.report as any)?.kept?.length ?? 0) > 0 && (
            <details className="t-compact"><summary className="cursor-pointer py-3">The sheet is behind in {(latest!.report as any).kept.length} {(latest!.report as any).kept.length === 1 ? "place" : "places"}: please update it</summary>
              <p className="text-[var(--text-secondary)]">A curator or an organizer changed these in the app, and the sheet still has the older value. The sync left them as they are.</p>
              <ul className="list-disc pl-5">{((latest!.report as any).kept as { key: string; field: string; kept: unknown; sheet: unknown }[]).slice(0, 50).map((k, i) => <li key={i}>{k.key}, {k.field.replace(/_/g, " ")}: the app has {readableValue(k.kept)}, the sheet has {readableValue(k.sheet)}</li>)}</ul></details>
          )}
        </Card>
      )}

      {tab === "diff" && sp.run && <p className="t-compact text-[var(--text-secondary)]">Showing the changes from one import run. <Link className="underline" href="/curate?tab=diff">Show every pending change</Link></p>}
      {tab === "diff" && <DiffTab db={db} runId={sp.run ?? null} />}
      {tab === "verify" && <VerifyTab db={db} />}
      {tab === "dedup" && <DedupTab db={db} />}
      {tab === "organizers" && <OrganizersTab db={db} q={sp.q ?? ""} page={pageNumber(sp.page)} />}
      {tab === "tickets" && <TicketsTab db={db} q={sp.q ?? ""} page={pageNumber(sp.page)} />}
      {tab === "claims" && <ClaimsQueue />}
      {tab === "tags" && <TagsTab db={db} />}
    </div>
  );
}

type Db = ReturnType<typeof supabaseAdmin>;

function TabError({ what }: { what: string }) {
  return <Card><ErrorNote>Could not load {what}. Refresh to try again.</ErrorNote></Card>;
}

async function DiffTab({ db, runId }: { db: Db; runId: string | null }) {
  const q = db.from("import_diffs").select("*").eq("status", "pending").order("created_at", { ascending: false }).limit(300);
  // With no run chosen the tab lists every pending change, so it always matches the number on the tab. Opening a
  // run from Import runs narrows it to that run.
  const { data, error } = runId ? await q.eq("run_id", runId) : await q;
  if (error) return <TabError what="pending changes" />;
  // "Accept all high-confidence" works on one run: offer it when the list is one run's changes.
  const runsShown = Array.from(new Set((data ?? []).map((d) => d.run_id)));
  if (!runId && runsShown.length === 1) runId = runsShown[0] as string;
  const keys = Array.from(new Set((data ?? []).filter((d) => d.entity === "event").map((d) => d.record_key)));
  const { data: names, error: namesErr } = keys.length ? await db.from("events").select("tedx_event_id, name").in("tedx_event_id", keys) : { data: [] as any[], error: null };
  if (namesErr) return <TabError what="event names" />;
  const nameBy = new Map((names ?? []).map((n: any) => [n.tedx_event_id, n.name]));
  const rows: DiffRow[] = (data ?? []).map((d) => ({ ...d, name: nameBy.get(d.record_key) ?? null }));
  return <DiffPanel runId={runId} rows={rows} />;
}

async function VerifyTab({ db }: { db: Db }) {
  const { data, error } = await db.from("verify_queue").select("*").order("interest", { ascending: false }).order("stale_days", { ascending: false }).limit(100);
  if (error) return <TabError what="the verify queue" />;
  const ids = (data ?? []).map((r) => r.id);
  const { data: extra, error: extraErr } = ids.length ? await db.from("events").select("id, event_url, form_url, status_source_url").in("id", ids) : { data: [] as any[], error: null };
  if (extraErr) return <TabError what="event links" />;
  const by = new Map((extra ?? []).map((e: any) => [e.id, e]));
  const rows: VerifyRow[] = (data ?? []).map((r) => ({ ...r, event_url: by.get(r.id)?.event_url ?? null, form_url: by.get(r.id)?.form_url ?? null, status_source_url: by.get(r.id)?.status_source_url ?? null }));
  return <VerifyPanel rows={rows} />;
}

async function DedupTab({ db }: { db: Db }) {
  const { data: flagged, error } = await db.from("events").select("id, name, city, event_date").eq("expired", false).eq("needs_review", true).limit(60);
  if (error) return <TabError what="possible duplicates" />;
  const flaggedList = flagged ?? [];
  if (!flaggedList.length) return <DedupPanel rows={[]} />;
  const candResults = await Promise.all(flaggedList.map(async (e) => ({ e, ...(await db.rpc("event_dedup_candidates", { p_event: e.id })) })));
  if (candResults.some((r) => r.error)) return <TabError what="duplicate candidates" />;
  const candidateIds = Array.from(new Set(candResults.flatMap((r) => ((r.data ?? []) as any[]).map((c) => String(c.candidate_id)))));
  const { data: candEvents, error: candErr } = candidateIds.length
    ? await db.from("events").select("id, name, city, event_date, expired").in("id", candidateIds).eq("expired", false)
    : { data: [] as any[], error: null };
  if (candErr) return <TabError what="candidate events" />;
  const byId = new Map((candEvents ?? []).map((ce: any) => [ce.id, ce]));
  // Pairs a curator chose to keep as two events. Only those pairs leave the list; any other pair of the same events stays.
  const flaggedIds = flaggedList.map((e) => e.id).join(",");
  const { data: decisions, error: decisionsErr } = await db.from("event_dedup_decisions").select("event_a, event_b").or(`event_a.in.(${flaggedIds}),event_b.in.(${flaggedIds})`);
  if (decisionsErr) return <TabError what="duplicate decisions" />;
  const rows: DedupRow[] = [];
  for (const { e, data: cands } of candResults) {
    for (const c of (cands ?? []) as any[]) {
      const ce = byId.get(c.candidate_id);
      if (ce) rows.push({ id: e.id, name: e.name, city: e.city, event_date: e.event_date, candidate_id: ce.id, candidate_name: ce.name, candidate_city: ce.city, candidate_date: ce.event_date, similarity: Number(c.similarity), km: c.km, days_apart: c.days_apart });
    }
  }
  return <DedupPanel rows={undecidedPairs(rows, (decisions ?? []) as PairDecision[])} />;
}

// A2-M29: the list is searched and paged on the server, so every organizer can be reached, not only the first 200.
async function OrganizersTab({ db, q, page }: { db: Db; q: string; page: number }) {
  const result = await loadOrganizerPage(db, q, page);
  if (!result.ok) return <TabError what={result.what} />;
  return <OrganizersPanel rows={result.rows} total={result.total} page={page} pageSize={ORGANIZER_PAGE_SIZE} q={q} />;
}

async function TicketsTab({ db, q, page }: { db: Db; q: string; page: number }) {
  let query = db.from("event_reports").select("id, kind, url, note, created_at, event_id, events(name)", { count: "exact" }).eq("status", "open");
  if (searchPattern(q)) {
    const { data: named } = await db.from("events").select("id").ilike("name", `%${searchPattern(q)}%`).limit(50);
    query = query.or(requestSearchFilter(q, ["note", "url"], ((named ?? []) as { id: string }[]).map((e) => e.id))!);
  }
  // Oldest first: the report that has waited longest is the one to answer first.
  const from = (page - 1) * CURATE_PAGE_SIZE;
  const { data, count, error } = await query.order("created_at", { ascending: true }).range(from, from + CURATE_PAGE_SIZE - 1);
  if (error) return <TabError what="tickets" />;
  const rows: TicketRow[] = ((data ?? []) as any[]).map((t) => ({ id: t.id, kind: t.kind, url: t.url, note: t.note, created_at: t.created_at, event_id: t.event_id, event_name: t.events?.name ?? null }));
  return <TicketsPanel rows={rows} total={count ?? rows.length} page={page} pageSize={CURATE_PAGE_SIZE} q={q} />;
}

async function TagsTab({ db }: { db: Db }) {
  const pickedIds: string[] = [];
  const seen = new Set<string>();
  const pageSize = 500;
  for (let from = 0; pickedIds.length < 40; from += pageSize) {
    const { data: page, error: pageErr } = await db.from("event_topics").select("event_id").eq("accepted", false).order("event_id").range(from, from + pageSize - 1);
    if (pageErr) return <TabError what="pending tags" />;
    for (const p of page ?? []) {
      if (!seen.has(p.event_id)) { seen.add(p.event_id); pickedIds.push(p.event_id); if (pickedIds.length >= 40) break; }
    }
    if ((page ?? []).length < pageSize) break;
  }
  if (!pickedIds.length) return <TagsPanel rows={[]} />;
  const [{ data: pending, error: pendingErr }, { data: evs, error: evsErr }] = await Promise.all([
    db.from("event_topics").select("event_id, tag, accepted").eq("accepted", false).in("event_id", pickedIds),
    db.from("events").select("id, name, theme").in("id", pickedIds),
  ]);
  if (pendingErr || evsErr) return <TabError what="pending tags" />;
  const tagsByEvent = new Map<string, { tag: string; accepted: boolean }[]>();
  for (const p of pending ?? []) {
    const list = tagsByEvent.get(p.event_id) ?? [];
    list.push({ tag: p.tag, accepted: p.accepted });
    tagsByEvent.set(p.event_id, list);
  }
  const rows: TagRow[] = (evs ?? []).map((e: any) => ({ event_id: e.id, name: e.name, theme: e.theme, tags: tagsByEvent.get(e.id) ?? [] }));
  return <TagsPanel rows={rows} />;
}
