// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

// The purchase journey before onboarding: the plan chosen while signed out survives login (link or typed code), a
// session that ran out during checkout comes back to the same choice, a payment that is still being confirmed is
// said calmly, and a cancelled checkout lands back on pricing. Plus the recoverable errors on the plan buttons and
// the review form.

const mocks = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: mocks.refresh }) }));
import { PlanButtons, AddonButtons, PortalButton } from "@/components/PlanButtons";
import { MemberReviews } from "@/components/reviews/MemberReviews";
import { newAccountLanding } from "@/lib/auth/afterLogin";
import { safeNextPath } from "@/lib/security/safePath";

const h = React.createElement;
const flush = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); });
const location = { href: "", search: "" };
beforeEach(() => {
  vi.stubGlobal("React", React); vi.resetAllMocks(); location.href = ""; location.search = "";
  vi.stubGlobal("location", location);
  Object.defineProperty(window, "location", { value: location, writable: true, configurable: true });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const json = (body: unknown, status = 200) => vi.fn(async () => new Response(JSON.stringify(body), { status }));
const press = async (name: string | RegExp) => { fireEvent.click(screen.getByRole("button", { name })); await flush(); };

describe("choosing a plan before logging in", () => {
  it("a signed-out visitor goes to login and the way back carries the chosen plan", async () => {
    render(h(PlanButtons, { seatsRemaining: 40, signedIn: false }));
    await press(/\$77 for six months/);
    expect(location.href).toBe("/login?next=%2Fpricing%3Fplan%3Dsix_month");
    expect(safeNextPath(decodeURIComponent(location.href.split("next=")[1]))).toBe("/pricing?plan=six_month");
  });

  it("a new account keeps the plan it chose (the pages after login are tested with the routes in recs-e-purchase-routes)", () => {
    expect(newAccountLanding(safeNextPath("/pricing?plan=six_month"))).toBe("/pricing?plan=six_month");
    expect(newAccountLanding(safeNextPath("/pricing?canceled=1"))).toBe("/pricing?canceled=1");
    // Something that is not the pricing page, or the purchase return, is not honoured for a new account.
    expect(newAccountLanding("/today?plan=six_month")).toBe("/onboarding");
  });

  it("back on pricing, signed in, the page says which plan was chosen and the buttons go to payment", async () => {
    location.search = "?plan=six_month";
    const f = json({ url: "https://checkout.stripe.example/s1" }); vi.stubGlobal("fetch", f);
    render(h(PlanButtons, { seatsRemaining: 40, signedIn: true })); await flush();
    expect(screen.getByRole("status").textContent).toContain("You chose the six-month plan.");
    await press(/\$77 for six months/);
    expect(JSON.parse((f.mock.calls[0] as any)[1].body)).toEqual({ period: "six_month", tier: "founding" });
    expect(location.href).toBe("https://checkout.stripe.example/s1");
  });

  it("an unknown plan in the address is ignored", async () => {
    location.search = "?plan=free_forever";
    render(h(PlanButtons, { seatsRemaining: 40, signedIn: true })); await flush();
    expect(screen.queryByRole("status")).toBeNull();
  });
});

describe("a session that ran out during checkout", () => {
  it("sends the member to log in again and back to the same choice, charging nothing", async () => {
    const f = json({ error: "NOT_AUTHENTICATED" }, 401); vi.stubGlobal("fetch", f);
    render(h(PlanButtons, { seatsRemaining: 40, signedIn: true }));
    await press(/\$147 for twelve months/);
    expect(location.href).toBe("/login?next=%2Fpricing%3Fplan%3Dtwelve_month");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("the review buttons go back to /reviews after logging in", async () => {
    vi.stubGlobal("fetch", json({ error: "NOT_AUTHENTICATED" }, 401));
    render(h(AddonButtons)); await press(/Script review/);
    expect(location.href).toBe("/login?next=%2Freviews");
  });
});

describe("a payment still being confirmed", () => {
  it("the checkout says so calmly in a boxed note and the buttons come back", async () => {
    vi.stubGlobal("fetch", json({ error: "ALREADY_MEMBER", message: "Your payment is being confirmed. Your plan will show under My account in a moment." }, 409));
    render(h(PlanButtons, { seatsRemaining: 40, signedIn: true }));
    await press(/\$17 a month/);
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("Your payment is being confirmed. Your plan will show under My account in a moment.");
    expect(alert.textContent).toContain("!");
    expect((screen.getByRole("button", { name: /\$17 a month/ }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("a network failure is boxed and says nothing was charged", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("offline"); }));
    render(h(PlanButtons, { seatsRemaining: 40, signedIn: true }));
    await press(/\$17 a month/);
    expect(screen.getByRole("alert").textContent).toContain("Nothing was charged");
  });

  it("the billing portal and the review buttons use the same boxed error", async () => {
    vi.stubGlobal("fetch", json({ error: "NO_SUBSCRIPTION" }, 400));
    render(h(PortalButton, { label: "Update card" })); await press("Update card");
    expect(screen.getByRole("alert").textContent).toContain("There is no Stripe subscription to manage for this plan.");
    cleanup();
    vi.stubGlobal("fetch", json({ message: "Something went wrong." }, 500));
    render(h(AddonButtons)); await press(/Application review/);
    expect(screen.getByRole("alert").textContent).toContain("Something went wrong.");
  });
});

describe("cancelling before onboarding", () => {
  it("the pricing page the member comes back to is kept through login, and the founding price terms are re-sent as shown", async () => {
    expect(newAccountLanding("/pricing?canceled=1")).toBe("/pricing?canceled=1");
    // A price that changed while the member was away is told, not applied: the buttons re-draw from the server.
    vi.stubGlobal("fetch", json({ error: "TERMS_CHANGED", message: "The founding price is no longer available. The plan on offer now is shown." }, 409));
    render(h(PlanButtons, { seatsRemaining: 40, signedIn: true }));
    await press(/\$17 a month/);
    expect(screen.getByRole("alert").textContent).toContain("The founding price is no longer available.");
    expect(mocks.refresh).toHaveBeenCalled();
    expect(screen.getByRole("button", { name: /\$97 a month/ })).toBeTruthy();
  });
});

describe("the review form after an error", () => {
  const purchased = { id: "r1", kind: "script_review", status: "purchased", due_at: "2027-01-08" };
  const typeAndSend = async () => {
    fireEvent.change(screen.getByLabelText("Script text"), { target: { value: "My whole script, pasted." } });
    fireEvent.change(screen.getByLabelText("Notes for the coach (optional)"), { target: { value: "Event in March." } });
    fireEvent.click(screen.getByRole("button", { name: "Submit for review" })); await flush();
  };
  const network = (submit: () => Response | Promise<Response>) => vi.stubGlobal("fetch", vi.fn(async (url: string) => String(url).endsWith("/submit") ? submit() : new Response(JSON.stringify({ reviews: [purchased] }))));

  it("a failed save keeps the text, says so in a boxed note, and the member can send again", async () => {
    network(() => new Response(JSON.stringify({ message: "We couldn't save that. Nothing was lost on your side. Please try again." }), { status: 500 }));
    render(h(MemberReviews, { applications: [], scripts: [], canBuy: true })); await flush();
    await typeAndSend();
    expect(screen.getByRole("alert").textContent).toContain("We couldn't save that.");
    expect((screen.getByLabelText("Script text") as HTMLTextAreaElement).value).toBe("My whole script, pasted.");
    expect((screen.getByLabelText("Notes for the coach (optional)") as HTMLTextAreaElement).value).toBe("Event in March.");
    expect((screen.getByRole("button", { name: "Submit for review" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("a lost connection keeps the text too", async () => {
    network(() => { throw new Error("offline"); });
    render(h(MemberReviews, { applications: [], scripts: [], canBuy: true })); await flush();
    await typeAndSend();
    expect(screen.getByRole("alert").textContent).toContain("We couldn't reach the server.");
    expect((screen.getByLabelText("Script text") as HTMLTextAreaElement).value).toBe("My whole script, pasted.");
  });

  it("an empty submission is refused with the rule in words, before anything is sent", async () => {
    const f = vi.fn(async (_url: string) => new Response(JSON.stringify({ reviews: [purchased] }))); vi.stubGlobal("fetch", f);
    render(h(MemberReviews, { applications: [], scripts: [], canBuy: true })); await flush();
    fireEvent.click(screen.getByRole("button", { name: "Submit for review" })); await flush();
    expect(screen.getByRole("alert").textContent).toContain("Paste your text, or choose an application or script to review.");
    expect(f.mock.calls.every(([u]) => !String(u).endsWith("/submit"))).toBe(true);
  });

  it("a payment link that could not be made is a boxed error and nothing was charged", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string) => String(url).endsWith("/checkout") ? new Response(JSON.stringify({}), { status: 500 }) : new Response(JSON.stringify({ reviews: [] }))));
    render(h(MemberReviews, { applications: [], scripts: [], canBuy: true })); await flush();
    fireEvent.click(screen.getAllByRole("button", { name: /Purchase review/ })[0]); await flush();
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("Nothing was charged");
    expect(alert.textContent).toContain("!");
  });
});
