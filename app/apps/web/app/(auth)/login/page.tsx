import { cookies } from "next/headers";
import Link from "next/link";
import { Wordmark } from "@/components/brand/Wordmark";
import { PRODUCT_NAME } from "@/lib/product";
import { sendMagicLink, verifyLoginCode } from "./actions";
import { Button } from "@onebigtalk/ui";
import { ErrorNote } from "@/components/ui/ErrorNote";
import { PortalButton } from "@/components/PlanButtons";
import { CompactTextSize } from "@/components/me/TextSizeControl";
import { TEXT_SIZE_COOKIE, parseTextSize } from "@/lib/ui/textSize";
import { currentUser } from "@/lib/supabase/server";
import { firstParam, safeNextPath } from "@/lib/security/safePath";
import { PENDING_LOGIN_PARAM, pendingLoginCookieName, pendingLoginId } from "@/lib/security/pendingLogin";

type Param = string | string[] | undefined;

// S0.4 Log in or start free. Passwordless. Same message whether or not the address exists.
// A search parameter given twice arrives as an array; each one is read as its first value, so a link such as
// /login?next=/today&next=/journey shows the form instead of failing (Codex audit, finding 45).
export default async function LoginPage({ searchParams }: { searchParams: Promise<{ sent?: Param; next?: Param; error?: Param; access?: Param; out?: Param; p?: Param }> }) {
  const raw = await searchParams;
  const sp = { sent: firstParam(raw.sent), next: firstParam(raw.next), error: firstParam(raw.error), access: firstParam(raw.access), out: firstParam(raw.out) };
  const nextPath = safeNextPath(sp.next, "");
  const isSent = sp.sent === "1";
  // The address this confirmation is for: the one stored under the id in this page's own URL (finding 19).
  const pending = isSent ? pendingLoginId(firstParam(raw[PENDING_LOGIN_PARAM])) : "";
  const textSize = parseTextSize((await cookies()).get(TEXT_SIZE_COOKIE)?.value);
  const pendingEmail = pending ? (await cookies()).get(pendingLoginCookieName(pending))?.value ?? "" : "";
  // Someone already signed in (a bookmark, the Back button) gets a way straight in instead of a second link.
  const signOutFailed = sp.out === "error";
  const signedIn = !sp.access && !isSent && (!sp.out || signOutFailed) ? await currentUser().catch(() => null) : null;
  // The "expired" message must not blame the link's age when the real cause may be the browser (P1-H2): a link opened
  // somewhere other than where it was asked for can fail while still fresh.
  const errorMessage = sp.error === "expired"
    ? "That link did not work. A link works once and lasts 15 minutes, and a newer email replaces an older one. If you opened it on a different device or browser than the one you asked from, try again on the original one. Enter your email and we will send a new link."
    : sp.error === "rate"
      ? "Too many link requests. Please wait a few minutes before trying again."
      : sp.error === "code"
        ? "That code did not work. Check the digits against the newest email and try again, or send a new link."
        : sp.error === "codelimit"
          ? "Too many tries. Please wait a few minutes, then type the code again or send a new link."
          : "That did not work. Check the address and try again in a minute.";
  return (
    <main className="mx-auto max-w-sm px-4 py-16">
      <p className="mb-6"><Link href="/" className="inline-flex min-h-11 items-center gap-2 t-title text-[var(--text-secondary)] hover:text-[var(--text)]"><span aria-hidden="true">←</span><Wordmark /></Link></p>
      <div className="mb-6"><CompactTextSize initial={textSize} /></div>
      <h1 className="t-page-title mb-2">Log in or start free</h1>
      <ol className="mb-3 flex flex-col gap-1 t-body">
        <li>Step 1: type your email address and press Send me a link.</li>
        <li>Step 2: open the email we send you and press the button inside it. There is no password to remember.</li>
      </ol>
      <p className="t-compact text-[var(--text-secondary)] mb-6">The link lasts 15 minutes. Three days of {PRODUCT_NAME} on us, no card, one idea and three events.</p>
      {signedIn && <p role="status" className="mb-4 rounded-[var(--radius)] border border-[var(--border-subtle)] bg-[var(--surface)] p-3 t-compact">You are already logged in{signedIn.email ? ` as ${signedIn.email}` : ""}. <Link href={nextPath || "/today"} className="font-medium underline">{nextPath ? "Continue where you left off" : "Go to your Today screen"}</Link></p>}
      {signOutFailed && !isSent && <p role="alert" className="mb-4 rounded-[var(--radius)] border border-[var(--danger-text)] bg-[var(--surface)] p-3 t-compact">We could not sign you out. Try again.</p>}
      {sp.out && !signOutFailed && !isSent && <p role="status" className="mb-4 rounded-[var(--radius)] border border-[var(--border-subtle)] bg-[var(--surface)] p-3 t-compact">You are logged out on this device.</p>}
      {sp.access === "paused" && <div role="status" className="mb-4 rounded-[var(--radius)] border border-[var(--border-subtle)] p-3 t-compact"><p>Your account is paused. You can manage or cancel your subscription in the billing portal.</p><div className="mt-2"><PortalButton label="Open billing portal" /></div><p className="mt-2">Contact support@globalbookpublishing.com if you need help.</p></div>}
      {sp.access === "invited" && <div role="status" className="mb-4 rounded-[var(--radius)] border border-[var(--border-subtle)] p-3 t-compact"><p>Your account is not active yet, so the member screens are closed for now. You do not need to sign up again. Write to support@globalbookpublishing.com and we will switch it on.</p><p className="mt-2">If you have a subscription, you can manage or cancel it in the billing portal.</p><div className="mt-2"><PortalButton label="Open billing portal" /></div></div>}
      {sp.access === "removed" && <div role="status" className="mb-4 rounded-[var(--radius)] border border-[var(--border-subtle)] p-3 t-compact"><p>Your account access has been removed. You can still manage or cancel your subscription in the billing portal.</p><div className="mt-2"><PortalButton label="Open billing portal" /></div><p className="mt-2">Contact support@globalbookpublishing.com if you believe this is a mistake.</p></div>}
      {isSent ? (
        <div role="status" className="rounded-[var(--radius-card)] border border-[var(--border-subtle)] bg-[var(--surface)] p-4">
          <p className="t-body">{pendingEmail ? `Check ${pendingEmail}.` : "Check your email."} If the address is right, a link is on its way.</p>
          <p className="mt-2 t-body">Step 2: open your email now. Look for a message from One Big Talk{pendingEmail ? ` at ${pendingEmail}` : ""} and press the button in it. If the page that opens shows a Log in button, press that too. You are then logged in there, and you can close this tab.</p>
          {(sp.error === "rate" || sp.error === "code" || sp.error === "codelimit") && <ErrorNote className="mt-2">{errorMessage}</ErrorNote>}
          <form action={verifyLoginCode} className="mt-4 flex flex-col gap-2" aria-labelledby="login-code-heading">
            <h2 id="login-code-heading" className="t-label">If your email shows a code, type it here</h2>
            <input type="hidden" name={PENDING_LOGIN_PARAM} value={pending} />
            <input type="hidden" name="next" value={nextPath} />
            {!pendingEmail && (<>
              <label className="t-label" htmlFor="code-email">Email address</label>
              <input id="code-email" name="email" type="email" required autoComplete="email" className="rounded-[var(--radius)] border border-[var(--input)] bg-[var(--surface)] px-3 py-2 t-body" />
            </>)}
            <label className="t-label" htmlFor="login-code">Code from the email (6 to 10 digits)</label>
            <input id="login-code" name="code" type="text" inputMode="numeric" autoComplete="one-time-code" required minLength={6} maxLength={12} pattern="[0-9 \-]{6,12}" className="rounded-[var(--radius)] border border-[var(--input)] bg-[var(--surface)] px-3 py-2 t-body tabular" />
            <div><Button variant="ghost" size="sm" type="submit">Log in with the code</Button></div>
          </form>
          <form action={sendMagicLink} className="mt-3">
            <input type="hidden" name="resend" value="1" />
            <input type="hidden" name={PENDING_LOGIN_PARAM} value={pending} />
            <input type="hidden" name="next" value={nextPath} />
            <div className="flex flex-wrap items-center gap-2">
              {pendingEmail && <Button variant="ghost" size="sm" type="submit">Send it again</Button>}
              <Link href={nextPath ? `/login?next=${encodeURIComponent(nextPath)}` : "/login"} className="inline-flex min-h-9 items-center px-3 t-compact text-[var(--text-secondary)] underline-offset-2 hover:underline">Use a different address</Link>
            </div>
          </form>
          <p className="mt-2 t-metadata text-[var(--text-muted)]">Nothing after a few minutes? Check your spam folder. The link works once and lasts 15 minutes.</p>
        </div>
      ) : (
        <form action={sendMagicLink} className="flex flex-col gap-3">
          <label className="t-label" htmlFor="email">Email address</label>
          <input id="email" name="email" type="email" required autoComplete="email" className="rounded-[var(--radius)] border border-[var(--input)] bg-[var(--surface)] px-3 py-2 t-body" />
          <input type="hidden" name="next" value={nextPath} />
          <Button type="submit">Send me a link</Button>
          {sp.error && <ErrorNote>{errorMessage}</ErrorNote>}
        </form>
      )}
    </main>
  );
}
