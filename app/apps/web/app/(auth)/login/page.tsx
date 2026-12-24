import Link from "next/link";
import { PRODUCT_NAME } from "@/lib/product";
import { sendMagicLink } from "./actions";
import { Button } from "@onebigtalk/ui";
import { PortalButton } from "@/components/PlanButtons";
import { currentUser } from "@/lib/supabase/server";

// S0.4 Log in or start free. Passwordless. Same message whether or not the address exists.
export default async function LoginPage({ searchParams }: { searchParams: Promise<{ sent?: string; next?: string; error?: string; access?: string; out?: string }> }) {
  const sp = await searchParams;
  // Someone already signed in (a bookmark, the Back button) gets a way straight in instead of a second link.
  const signOutFailed = sp.out === "error";
  const signedIn = !sp.access && !sp.sent && (!sp.out || signOutFailed) ? await currentUser().catch(() => null) : null;
  return (
    <main className="mx-auto max-w-sm px-4 py-16">
      <p className="mb-6"><Link href="/" className="inline-flex min-h-11 items-center t-compact text-[var(--text-secondary)] hover:text-[var(--text)]">← {PRODUCT_NAME}</Link></p>
      <h1 className="t-page-title mb-2">Log in or start free</h1>
      <p className="t-compact text-[var(--text-secondary)] mb-6">No password. The link lasts 15 minutes. Three days of {PRODUCT_NAME} on us, no card, one idea and three events.</p>
      {signedIn && <p role="status" className="mb-4 rounded-[var(--radius)] border border-[var(--border-subtle)] bg-[var(--surface)] p-3 t-compact">You are already logged in{signedIn.email ? ` as ${signedIn.email}` : ""}. <Link href="/today" className="font-medium underline">Go to your Today screen</Link></p>}
      {signOutFailed && !sp.sent && <p role="alert" className="mb-4 rounded-[var(--radius)] border border-[var(--danger-text)] bg-[var(--surface)] p-3 t-compact">We could not sign you out. Try again.</p>}
      {sp.out && !signOutFailed && !sp.sent && <p role="status" className="mb-4 rounded-[var(--radius)] border border-[var(--border-subtle)] bg-[var(--surface)] p-3 t-compact">You are logged out on this device.</p>}
      {sp.access === "paused" && <div role="status" className="mb-4 rounded-[var(--radius)] border border-[var(--border-subtle)] p-3 t-compact"><p>Your account is paused. You can manage or cancel your subscription in the billing portal.</p><div className="mt-2"><PortalButton label="Open billing portal" /></div><p className="mt-2">Contact support@globalbookpublishing.com if you need help.</p></div>}
      {sp.access === "removed" && <div role="status" className="mb-4 rounded-[var(--radius)] border border-[var(--border-subtle)] p-3 t-compact"><p>Your account access has been removed. You can still manage or cancel your subscription in the billing portal.</p><div className="mt-2"><PortalButton label="Open billing portal" /></div><p className="mt-2">Contact support@globalbookpublishing.com if you believe this is a mistake.</p></div>}
      {sp.sent ? (
        <div role="status" className="rounded-[var(--radius-card)] border border-[var(--border-subtle)] bg-[var(--surface)] p-4">
          <p className="t-body">Check {sp.sent}. If the address is right, a link is on its way.</p>
          <form action={sendMagicLink} className="mt-3"><input type="hidden" name="email" value={sp.sent} /><input type="hidden" name="next" value={sp.next ?? ""} /><div className="flex flex-wrap items-center gap-2"><Button variant="ghost" size="sm" type="submit">Send it again</Button><Link href={sp.next ? `/login?next=${encodeURIComponent(sp.next)}` : "/login"} className="inline-flex min-h-9 items-center px-3 t-compact text-[var(--text-secondary)] underline-offset-2 hover:underline">Use a different address</Link></div></form>
          <p className="mt-2 t-metadata text-[var(--text-muted)]">Nothing after a few minutes? Check your spam folder. The link works once and lasts 15 minutes.</p>
        </div>
      ) : (
        <form action={sendMagicLink} className="flex flex-col gap-3">
          <label className="t-label" htmlFor="email">Email address</label>
          <input id="email" name="email" type="email" required autoComplete="email" className="rounded-[var(--radius)] border border-[var(--input)] bg-[var(--surface)] px-3 py-2 t-body" />
          <input type="hidden" name="next" value={sp.next ?? ""} />
          <Button type="submit">Send me a link</Button>
          {sp.error && <p role="alert" className="t-compact text-[var(--danger-text)]">{sp.error === "expired" ? "That link has expired or was already used. Enter your email and we will send a new one." : "That did not work. Check the address and try again in a minute."}</p>}
        </form>
      )}
    </main>
  );
}
