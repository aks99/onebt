import { redirect } from "next/navigation";
import { currentUser, supabaseServer } from "@/lib/supabase/server";
import { currentTalk } from "@/lib/talks";
import { MemberReviews, type ReviewChoice } from "@/components/reviews/MemberReviews";
import { PRICING } from "@/lib/product";
import { boughtNotice } from "@/lib/reviews-ui";
import { WhatToDo } from "@/components/ui/WhatToDo";

export const dynamic = "force-dynamic";

// Decision 5A: paid human reviews. The member picks one of their own applications or scripts, or pastes text.
export default async function ReviewsPage({ searchParams }: { searchParams: Promise<{ bought?: string; session_id?: string }> }) {
  const sp = await searchParams;
  const user = await currentUser();
  if (!user) redirect("/login?next=/reviews");
  const talk = await currentTalk(user.id);
  const sb = await supabaseServer();
  // Checkout decides for good. If the plan cannot be read here the buttons stay, so a paying member is not turned away.
  const { data: paid, error: planError } = await sb.rpc("has_paid_plan", { p_user: user.id });
  const [apps, scripts] = talk
    ? await Promise.all([
        sb.from("applications").select("id, event_name_manual, events:tracked_catalogue_events(name)").eq("talk_id", talk.id).order("updated_at", { ascending: false }).limit(30),
        sb.from("script_versions").select("id, version, scripts!script_versions_script_id_fkey!inner(talk_id, user_id, locked_version_id)").eq("scripts.talk_id", talk.id).eq("scripts.user_id", user.id).order("version", { ascending: false }).limit(5),
      ])
    : [{ data: [] }, { data: [] }];
  // Back from Stripe: the review row is made when Stripe confirms the payment, which can be a moment after the return.
  let bought: ReturnType<typeof boughtNotice> = null;
  if (sp.bought) {
    const { data: mine } = await sb.from("reviews").select("kind, created_at").eq("user_id", user.id).order("created_at", { ascending: false }).limit(10);
    bought = boughtNotice(sp.bought, (mine ?? []) as { kind: string; created_at: string | null }[]);
  }
  const refresh = `/reviews?bought=${encodeURIComponent(sp.bought ?? "")}${sp.session_id ? `&session_id=${encodeURIComponent(sp.session_id)}` : ""}`;
  const applications: ReviewChoice[] = ((apps.data ?? []) as any[]).map((a) => ({ id: a.id, label: a.events?.name ?? a.event_name_manual ?? "Application" }));
  const scriptChoices: ReviewChoice[] = ((scripts.data ?? []) as any[]).map((s) => ({ id: s.id, label: `Script version ${s.version}${talk?.title ? `: ${talk.title}` : ""}` }));
  return (
    <div className="flex flex-col gap-4">
      <div><h1 className="t-page-title">Human reviews</h1><p className="t-compact text-[var(--text-secondary)]">${PRICING.addons.applicationReview} each. Written by a person on our team, returned in writing within {PRICING.addons.slaBusinessDays} business days.</p></div>
      {bought && (
        <div role="status" className="rounded-[var(--radius)] border border-[var(--accent-outline)] bg-[var(--surface-2)] p-3 t-compact">
          {bought.state === "paid"
            ? "Your review is paid for. Send your material below."
            : <>Thank you. Your payment is being confirmed, and this can take a minute. Your review will appear below as soon as it is. <a href={refresh} className="inline-flex min-h-11 items-center underline">Refresh this page</a></>}
        </div>
      )}
      <WhatToDo steps={["Buy a review when you want a person on our team to read your application or script.", "Send us what you want reviewed, using the form on this page.", "Your written notes appear here when they are ready."]} />
      <MemberReviews applications={applications} scripts={scriptChoices} canBuy={!!planError || paid === true} />
    </div>
  );
}
