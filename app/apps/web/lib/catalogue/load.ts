import { supabaseServer } from "@/lib/supabase/server";
import { rankEvents, type MatchEvent, type MatchIdea, type MatchProfile, type MatchResult } from "./matching";
import type { EventCardData, MemberState } from "@/components/events/EventCard";
import { eventSearchFilter } from "./search";
import { applicationsByEvent, earlierLinks } from "@/lib/pipeline/cycle";
import { freeRecordLeft } from "@/lib/pipeline/freeRecord";

// Loads what the Event Finder needs with RLS on: the catalogue slice, the member's locked idea and profile,
// accepted tags, and the member's own target, watch and application sets. Ranks in memory (a few thousand rows).

export interface Filters { country?: string; region?: string; city?: string; type?: string; status?: string; from?: string; to?: string; deadlineWithin?: number; slot?: number; watch?: boolean; q?: string; local?: boolean }

export interface FinderData {
  events: EventCardData[]; matches: Map<string, MatchResult>; state: Map<string, MemberState>;
  apply: MatchResult[]; watch: MatchResult[]; idea: MatchIdea | null; hasMemberAccess: boolean; profile: MatchProfile; freeRecordLeft: boolean;
}

export async function loadFinder(userId: string, talkId: string | null, f: Filters, now = new Date()): Promise<FinderData> {
  const sb = await supabaseServer();
  const { data: access, error: accessError } = await sb.rpc("has_full_catalogue_access", { p_user: userId });
  if (accessError) throw new Error(accessError.message);
  const member = access === true;
  function memberEvents() {
    const today = now.toISOString().slice(0, 10);
    let q = sb.from("catalogue_events").select("id, name, city, region, country_code, venue, lat, lng, event_type, event_date, theme, theme_history, application_status, application_deadline, deadline_time, deadline_timezone, deadline_timezone_status, status_label, local_connection_required, pitch_video_required, talk_length_target, last_verified_at, source, curator_verified, expired")
      .eq("curator_verified", true).eq("expired", false).or(`event_date.is.null,event_date.gte.${today}`).limit(800);
    if (f.country) q = q.eq("country_code", f.country.toUpperCase());
    if (f.region) q = q.ilike("region", `%${f.region}%`);
    if (f.city) q = q.ilike("city", `%${f.city}%`);
    if (f.type) q = q.eq("event_type", f.type);
    if (f.status) q = q.eq("application_status", f.status);
    if (f.from) q = q.gte("event_date", f.from);
    if (f.to) q = q.lte("event_date", f.to);
    if (f.q) {
      // A2-L5: punctuation in the search becomes the one-character wildcard, so "O'Brien" finds O’Brien and "Coca-Cola" finds
      // Coca-Cola. Nothing that has a meaning inside PostgREST's .or() text gets through (see search.ts).
      const filter = eventSearchFilter(f.q);
      if (filter) q = q.or(filter);
    }
    return q;
  }
  const [{ data: evs, error: eventsError }, { data: idea }, { data: profile }, { data: targets }, { data: watches }, { data: apps }, oneRecordLeft] = await Promise.all([
    member ? memberEvents() : sb.rpc("spark_event_preview"),
    talkId ? sb.from("ideas").select("title_working, throughline, belief_challenged").eq("talk_id", talkId).eq("status", "locked").maybeSingle() : Promise.resolve({ data: null }),
    sb.from("profiles").select("city, region, country_code, travel_radius_km, hometown, alma_mater, places_lived").eq("user_id", userId).maybeSingle(),
    sb.from("target_list").select("event_id").eq("user_id", userId),
    sb.from("event_watches").select("event_id").eq("user_id", userId),
    sb.from("applications").select("id, event_id, status, cycle_year, created_at, applied_at").eq("user_id", userId).not("event_id", "is", null).order("created_at", { ascending: true }),
    freeRecordLeft(sb, userId),
  ]);
  if (eventsError) throw new Error(eventsError.message);
  // F1.4.4 Local-connection finder: events in the member's city, hometown, places lived, or at the alma mater.
  let list = (evs ?? []) as any[];
  if (member && f.local) {
    const places = [profile?.city, profile?.region, profile?.hometown, ...((profile?.places_lived as string[] | null) ?? [])].filter((x): x is string => !!x && x.trim().length > 1).map((x) => x.toLowerCase());
    const alma = profile?.alma_mater?.toLowerCase();
    list = list.filter((e) => {
      const here = [e.city, e.region, e.venue].filter(Boolean).map((x: string) => x.toLowerCase());
      const placeHit = places.some((p) => here.some((h) => h.includes(p) || p.includes(h)));
      const almaHit = !!alma && alma.length > 3 && (`${e.name} ${e.venue ?? ""}`.toLowerCase().includes(alma) || (e.event_type === "university" && here.some((h) => alma.includes(h))));
      return placeHit || almaHit;
    });
  }
  const ids = list.map((e) => e.id);
  const { data: tags } = member && ids.length ? await sb.from("event_topics").select("event_id, tag").eq("accepted", true).in("event_id", ids) : { data: [] as any[] };
  const tagBy = new Map<string, string[]>(); for (const t of tags ?? []) tagBy.set(t.event_id, [...(tagBy.get(t.event_id) ?? []), t.tag]);
  const matchEvents: MatchEvent[] = list.map((e) => ({ ...e, theme_history: (e.theme_history as any[]) ?? [], tags: tagBy.get(e.id) ?? [], remote_friendly: null }));
  const matchIdea: MatchIdea | null = idea ? { title: idea.title_working, throughline: idea.throughline, belief: idea.belief_challenged } : null;
  const mp: MatchProfile = { city: profile?.city ?? null, region: profile?.region ?? null, country_code: profile?.country_code ?? null, travel_radius_km: profile?.travel_radius_km ?? null };
  const ranked = member ? rankEvents(matchIdea ?? { title: null, throughline: null, belief: null }, mp, matchEvents, now) : null;
  // Spark rows are already ordered by the database, with all deadline-derived details removed.
  let apply = ranked ? ranked.apply : list.map((e): MatchResult => ({
    eventId: e.id, bucket: "apply", score: 0,
    parts: { theme: 0, geography: 0, deadline: 0, openCall: 0 },
    why: [], caution: null, daysToDeadline: null, distanceKm: null,
  }));
  let watch = ranked?.watch ?? [];
  // A2-M24: the deadline and talk-length filters apply to both lists. An event with no deadline does not pass "deadline
  // within", and a deadline that has passed is not within anything.
  const byEventId = new Map(matchEvents.map((e) => [e.id, e]));
  const passes = (r: MatchResult) => {
    if (f.deadlineWithin && !(r.daysToDeadline !== null && r.daysToDeadline >= 0 && r.daysToDeadline <= f.deadlineWithin)) return false;
    if (f.slot) { const t = byEventId.get(r.eventId)?.talk_length_target; if (t) { const nums = t.match(/\d+/g)?.map(Number) ?? []; if (nums.length > 0 && !nums.some((n) => n >= f.slot!)) return false; } }
    return true;
  };
  if (member) { apply = apply.filter(passes); watch = watch.filter(passes); }
  const matches = new Map<string, MatchResult>([...apply, ...watch].map((r) => [r.eventId, r]));
  const tSet = new Set((targets ?? []).map((t) => t.event_id)), wSet = new Set((watches ?? []).map((w) => w.event_id));
  // A2-M13: "tracked" means an application for the current cycle. An earlier year's application is a separate link.
  const appsByEvent = applicationsByEvent(((apps ?? []) as any[]).map((a) => ({ id: a.id as string, event_id: a.event_id as string, status: String(a.status ?? ""), cycle_year: (a.cycle_year as number | null) ?? null, created_at: (a.created_at as string | null) ?? null, applied_at: (a.applied_at as string | null) ?? null })), now);
  const state = new Map<string, MemberState>(ids.map((id) => { const g = appsByEvent.get(id); return [id, { targeted: tSet.has(id), tracked: !!g?.current, watched: wSet.has(id), applicationId: g?.current?.id ?? null, earlier: earlierLinks(g?.earlier ?? []) }]; }));
  // What is shown is what is counted: a member's lists, or the spark preview as it came.
  const shownIds = new Set([...apply, ...watch].map((r) => r.eventId));
  const shown = member ? list.filter((e) => shownIds.has(e.id)) : list;
  return { events: shown as EventCardData[], matches: member ? matches : new Map(), state,
    apply, watch, idea: matchIdea, hasMemberAccess: member, profile: mp, freeRecordLeft: oneRecordLeft };
}
