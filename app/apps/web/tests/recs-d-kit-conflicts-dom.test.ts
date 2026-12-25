// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { PressKit } from "@/components/amplify/PressKit";
import { ArticlePitches } from "@/components/amplify/ArticlePitches";

// When another tab saved first, the member's own text stays on screen and the message says what to do.

const h = React.createElement;
const flush = () => act(async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); });
const bodies: Record<string, unknown>[] = [];
let reply: () => Response;
beforeEach(() => {
  bodies.length = 0; vi.stubGlobal("React", React);
  vi.stubGlobal("fetch", vi.fn(async (_u: string, init: { body: string }) => { bodies.push(JSON.parse(init.body).payload); return reply(); }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const conflict = () => new Response(JSON.stringify({ error: "KIT_CHANGED" }), { status: 409 });
const saved = (stamp: string) => () => new Response(JSON.stringify({ ok: true, updated_at: stamp }), { status: 200 });

describe("article pitches", () => {
  const props = { talkId: "t", initialTitle: "Title", initialBody: "Body", initialPitches: [], updatedAt: "2026-12-25T10:00:00.000001+00:00" };
  it("sends the stamp it loaded, then the one it got back", async () => {
    render(h(ArticlePitches, props));
    reply = saved("2026-12-25T10:00:00.000002+00:00");
    fireEvent.change(screen.getByLabelText("Body"), { target: { value: "Body 1" } });
    fireEvent.click(screen.getByRole("button", { name: /^Save/ })); await flush();
    reply = saved("2026-12-25T10:00:00.000003+00:00");
    fireEvent.change(screen.getByLabelText("Body"), { target: { value: "Body 2" } });
    fireEvent.click(screen.getByRole("button", { name: /^Save/ })); await flush();
    expect(bodies.map((b) => b.seen)).toEqual(["2026-12-25T10:00:00.000001+00:00", "2026-12-25T10:00:00.000002+00:00"]);
  });
  it("after a conflict the typed text is still there and the message says to copy it and reload", async () => {
    render(h(ArticlePitches, props));
    const field = screen.getByLabelText("Body") as HTMLTextAreaElement;
    fireEvent.change(field, { target: { value: "My careful edit" } });
    reply = conflict;
    fireEvent.click(screen.getByRole("button", { name: /^Save/ })); await flush();
    expect((screen.getByLabelText("Body") as HTMLTextAreaElement).value).toBe("My careful edit");
    expect(screen.getByRole("alert").textContent).toContain("Copy anything you want to keep, then reload");
  });
});

describe("press kit", () => {
  const initial = { one_sentence_idea: "Idea", bio: "Bio", abstract: "", pull_quotes: [], official_video_url: "", speaking_topics: [], prior_stages: [], contact_email: "a@example.com" };
  it("keeps what was typed after a conflict", async () => {
    render(h(PressKit, { talkId: "t", initial, updatedAt: null }));
    fireEvent.change(screen.getByLabelText("Bio"), { target: { value: "My new bio" } });
    reply = conflict;
    fireEvent.click(screen.getAllByRole("button", { name: /^Save/ })[0]); await flush();
    expect((screen.getByLabelText("Bio") as HTMLTextAreaElement).value).toBe("My new bio");
    expect(bodies[0].seen).toBeNull();
    expect(screen.getByRole("alert").textContent).toContain("reload");
  });
});
