import Link from "next/link";
import { redirect } from "next/navigation";
import { Card, usMonthYear } from "@onebigtalk/ui";
import { currentUser, supabaseServer } from "@/lib/supabase/server";
import { currentTalk } from "@/lib/talks";
import { currentRole } from "@/lib/roles";
import { PRODUCT_NAME, THE_PROMISE } from "@/lib/product";
import { Wordmark } from "@/components/brand/Wordmark";
import { IdeaSpark } from "@/components/idea-lab/IdeaSpark";
import { PathAndQuestions, PickAndMatch, SaveEvents, type MatchRow, type OnboardingIdea } from "@/components/onboarding/Steps";
import { acknowledgeExpectations } from "./actions";
import { signOut } from "@/app/(auth)/login/actions";
import { ExpectationsAck } from "@/components/onboarding/ExpectationsAck";
import { postOnboardingLanding } from "@/lib/onboarding/landing";
import { activePreviewRole } from "@/lib/preview/server";
import { onboardingSteps, type OnboardingStep } from "@/lib/onboarding/steps";
import { StepLine } from "@/components/onboarding/StepLine";

export const dynamic = "force-dynamic";

// Onboarding (5.4): the first session produces a scored idea and a shortlist in under 12 minutes.
// The step is derived from what exists, so a member who leaves and returns resumes where they were.
export default async function OnboardingPage({ searchParams }: { searchParams: Promise<{ step?: string }> }) {
  const user = await currentUser();
  if (!user) redirect("/login?next=/onboarding");
  const sb = await supabaseServer();
  const sp = await searchParams;
  const [{ data: profile }, talk] = await Promise.all([
    sb.from("profiles").select("expertise_line, city, country_code, expectation_acknowledged_at").eq("user_id", user.id).maybeSingle(),
    currentTalk(user.id),
  ]);
  // A no-login preview (lib/preview) may open onboarding although the sample member has finished it.
  const preview = await activePreviewRole();
  if (profile?.expectation_acknowledged_at && sp.step !== "expect" && !preview) redirect("/today");
  // A curator or admin has no talk by default, so Journey, Write and the other member screens send them here.
  // Say why, and give them the way back to their own console.
  const role = talk ? null : await currentRole();
  const staffHome = role?.role === "admin" ? { href: "/admin", label: "Admin", who: "an admin" } : role?.role === "curator" ? { href: "/curate", label: "Curator Console", who: "a curator" } : null;

  let step: OnboardingStep;
  let ideas: OnboardingIdea[] = [];
  if (!talk || !profile?.expertise_line) step = "path";
  else {
    const { data } = await sb.from("ideas").select("id, title_working, throughline, score").eq("talk_id", talk.id).neq("status", "archived").order("created_at", { ascending: false }).limit(5);
    ideas = (data ?? []) as OnboardingIdea[];
    step = sp.step === "expect" ? "expect" : talk.path !== "apply" && talk.path !== "invited" ? "expect" : ideas.length === 0 ? "spark" : "pick";
    if (talk.path === "invited" && sp.step !== "expect") step = ideas.length === 0 ? "spark" : "pick";
    // The optional events step is on the apply path only, and only once there is an idea. Anything else falls back.
    if (step === "pick" && sp.step === "events" && talk.path === "apply") step = "events";
  }

  // The paste is saved before the ideas are generated. Show it again when the member comes back (after a failed
  // generation, a reload or a new login), so the text they pasted is never seen as lost.
  let pasted = "";
  if (step === "spark" && talk) {
    const { data: dossier } = await sb.from("idea_dossiers").select("pasted_material").eq("talk_id", talk.id).order("updated_at", { ascending: false }).limit(1).maybeSingle();
    pasted = dossier?.pasted_material ?? "";
  }

  let matches: MatchRow[] = [];
  let showDeadlines = false;
  const today = new Date().toISOString().slice(0, 10);
  if (step === "events" && talk) {
    const { data: member } = await sb.rpc("has_full_catalogue_access", { p_user: user.id });
    const baseSelect = () => sb.from("catalogue_events").select("id, name, city, country_code, theme, application_deadline, event_date, application_status")
      .eq("curator_verified", true).eq("expired", false).eq("application_status", "open")
      .or(`application_deadline.is.null,application_deadline.gte.${today}`)
      .order("application_deadline", { ascending: true, nullsFirst: false }).order("name");
    const [eventsResult, { data: tracked }] = await Promise.all([
      member
        ? (profile?.country_code
          ? Promise.all([baseSelect().eq("country_code", profile.country_code).limit(3), baseSelect().limit(6)])
              .then(([homeRes, allRes]) => {
                const seen = new Set<string>();
                const merged: any[] = [];
                for (const row of [...(homeRes.data ?? []), ...(allRes.data ?? [])]) {
                  if (!seen.has(row.id)) { seen.add(row.id); merged.push(row); }
                }
                return { data: merged };
              })
          : baseSelect().limit(6))
        : sb.rpc("spark_event_preview"),
      sb.from("target_list").select("event_id").eq("user_id", user.id),
    ]);
    const events = eventsResult.data;
    showDeadlines = (events ?? []).some((event: MatchRow) => event.application_deadline !== null);
    const trackedIds = new Set(((tracked ?? []) as { event_id: string }[]).map((t) => t.event_id));
    // Step 5 ranking: open call, soonest deadline, home country first. The matching engine with theme fit
    // and past-speaker topics replaces this in step 6 (Appendix C).
    const candidates = ((events ?? []) as any[]).map((e) => ({ ...e, home: !!profile?.country_code && e.country_code === profile.country_code }));
    matches = (member ? candidates.sort((a, b) => Number(b.home) - Number(a.home)) : candidates)
      .slice(0, 3)
      .map((e) => {
        const statusReason = e.application_status === "open"
          ? "open call"
          : e.application_status === "rolling"
            ? "rolling applications"
            : e.application_status === "announced"
              ? "event announced"
              : "call status listed";
        return {
          id: e.id, name: e.name, city: e.city, country_code: e.country_code, theme: e.theme, application_deadline: e.application_deadline, event_date: e.event_date, tracked: trackedIds.has(e.id),
          reasons: [e.theme ? `theme "${e.theme}"` : statusReason, e.home ? "in your country" : "outside your country; check eligibility", e.event_date ? `event ${usMonthYear(e.event_date)}` : "date to be announced"],
        };
      });
  }

  const steps = onboardingSteps(talk?.path);
  const stepIndex = steps.indexOf(step);
  const thisYear = new Date().getUTCFullYear();

  return (
    <div className="min-h-dvh bg-[var(--bg)] text-[var(--text)]">
      <header className="flex min-h-14 flex-wrap items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--surface)] px-4">
        <span className="t-title max-[374px]:text-[1.2rem]!"><Wordmark /></span>
        <div className="flex items-center gap-3">
          <ol className="hidden gap-1 sm:flex" aria-hidden="true">
            {steps.map((s, i) => <li key={s} className={`h-1.5 w-8 rounded-full ${s === step ? "bg-[var(--text)]" : i < stepIndex ? "bg-[var(--accent-solid)]" : "bg-[var(--surface-2)]"}`} />)}
          </ol>
          {/* Onboarding never traps a member: My account (plan, billing, text size) opens with no talk (P1-M3). */}
          <Link href="/me/plan" className="inline-flex min-h-11 items-center rounded-[var(--radius)] px-2 t-compact text-[var(--text-secondary)] hover:bg-[var(--surface-2)]">My account</Link>
          <form action={signOut}><button type="submit" className="inline-flex min-h-11 items-center rounded-[var(--radius)] px-2 t-compact text-[var(--text-secondary)] hover:bg-[var(--surface-2)]">Log out</button></form>
        </div>
      </header>
      <main className="mx-auto w-full max-w-3xl px-4 py-8">
        {staffHome && (
          <div role="note" className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface-2)] p-3">
            <p className="t-compact">You are signed in as {staffHome.who}. The member screens need a talk of your own; set one up below only if you want to use them yourself.</p>
            <Link href={staffHome.href} className="inline-flex min-h-11 items-center rounded-[var(--radius)] border border-[var(--border-strong)] bg-[var(--surface)] px-3 t-compact font-medium">Back to {staffHome.label}</Link>
          </div>
        )}
        {step === "path" && <PathAndQuestions initialPath={talk?.path} thisYear={thisYear} />}
        {step === "spark" && talk && (
          <Card className="flex flex-col gap-4">
            <StepLine path={talk.path} current="spark" />
            <div><h1 className="t-page-title">Give the Idea Lab something to work with</h1><p className="t-body text-[var(--text-secondary)]">Paste a bio, a book summary or your LinkedIn About. You get five candidate ideas with scores. No audio or video, ever. You only type or paste text, and it is saved to your account.</p></div>
            <IdeaSpark talkId={talk.id} initialText={pasted} allowanceLeft={null} interviewHref="/find/idea-lab/interview" />
          </Card>
        )}
        {step === "pick" && talk && <PickAndMatch ideas={ideas} path={talk.path} initialPicked={ideas.find((i) => !!talk.title && i.title_working === talk.title)?.id ?? null} />}
        {step === "events" && talk && <SaveEvents talkId={talk.id} matches={matches} showDeadlines={showDeadlines} path={talk.path} today={today} />}
        {step === "expect" && (
          <div className="flex flex-col gap-4">
            <StepLine path={talk?.path ?? null} current="expect" />
            <h1 className="t-page-title">What to expect</h1>
            <Card className="flex flex-col gap-3 t-body">
              <p>Most open-call city events accept a single-digit percentage of applicants. Expect to apply to 10 to 20 well-matched events over 3 to 12 months. Many speakers hear no dozens of times before a yes.</p>
              <p>A first-year view count in the low thousands is normal. Fewer than 1% of TEDx talks are lifted to TED.com, and that can take 15 months.</p>
              <p>What we track instead: applications sent, interviews, acceptances, assets built, stages booked.</p>
              <p>What {PRODUCT_NAME} does not do: it never submits an application for you, never contacts an organizer, and never records anything. You write; it helps you write better and keep going.</p>
              <p className="t-compact text-[var(--text-secondary)]">{THE_PROMISE}</p>
            </Card>
            <div className="flex flex-wrap items-center gap-3">
              <ExpectationsAck action={acknowledgeExpectations} landing={postOnboardingLanding(user.created_at)} />
              {!profile?.expectation_acknowledged_at && <Link href={talk?.path === "apply" ? "/onboarding?step=events" : "/onboarding"} className="inline-flex min-h-11 items-center px-2 t-compact underline">Back</Link>}
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
