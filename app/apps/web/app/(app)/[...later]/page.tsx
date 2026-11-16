import Link from "next/link";
import { notFound } from "next/navigation";
import { Card } from "@onebigtalk/ui";

// Placeholder for the screens that arrive after launch, so their navigation entries lead somewhere honest.
// Every other unknown address under the app is a plain not-found page.
const DEFERRED = new Set(["prompter", "runs", "plan", "event-day", "nerves", "readiness", "audiences"]);

export default async function LaterPage({ params }: { params: Promise<{ later: string[] }> }) {
  const { later } = await params;
  const leaf = later[later.length - 1] ?? "";
  if (DEFERRED.has(leaf)) return (
    <Card className="flex flex-col gap-2">
      <h1 className="t-title">After launch</h1>
      <p className="t-body text-[var(--text-secondary)]">The prompter, run log, rehearsal plan, event-day kit and nerves kit arrive after launch. Memorize and the practice timer are ready now.</p>
      <Link href="/deliver/memorize" className="t-compact underline">Go to Memorize</Link>
    </Card>
  );
  // Anything else is simply not a page: say so, instead of showing build notes to a member.
  notFound();
}
