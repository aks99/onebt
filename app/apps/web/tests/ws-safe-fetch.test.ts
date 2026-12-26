import { afterAll, beforeAll, describe, expect, it } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { isSharedSuffix, onSite } from "@/lib/security/sameSite";
import { createSafeFetch, extractPage, newRequestBudget, fetchTalkLink, isPublicAddress, pinnedLookup, safeFetchPage, safeFetchPages, type Deps } from "@/lib/security/safeFetch";

// Plan 5.5 / ws-safe-fetch. The guarded core is the real one; a plain local server stands in for the far side through an
// injected request function (the same lookup, address check, timer and caps run for real). The exported functions the app uses
// take no options, so the URL-shape refusals below run on them directly and never touch the network.

describe("isPublicAddress", () => {
  const no = ["0.0.0.0", "0.1.2.3", "10.0.0.1", "100.64.0.1", "100.127.255.255", "127.0.0.1", "127.255.255.254", "169.254.169.254", "172.16.0.1", "172.31.255.255", "192.0.0.8", "192.0.2.1", "192.88.99.1", "192.168.1.1", "198.18.0.1", "198.19.255.255", "198.51.100.7", "203.0.113.9", "224.0.0.1", "239.255.255.255", "240.0.0.1", "255.255.255.255",
    "::", "::1", "fe80::1", "fc00::1", "fd12::1", "ff02::1", "2001:db8::1", "2001:0:4136:e378:8000:63bf:3fff:fdd2", "2002:c000:204::1", "3fff::1", "3fff:fff::1", "2001:2::1", "2001:10::1", "64:ff9b::7f00:1", "64:ff9b::10.0.0.1", "64:ff9b:0:0:0:0:a9fe:a9fe",
    "::ffff:127.0.0.1", "::ffff:7f00:1", "0:0:0:0:0:ffff:7f00:0001", "::FFFF:10.1.2.3", "::ffff:a9fe:a9fe", "::ffff:c0a8:101", "::10.0.0.1", "5f00::1", "4000::1",
    "", "garbage", "1.2.3", "1.2.3.4.5", "256.1.1.1", "010.0.0.1", "1.2.3.4%eth0", "fe80::1%eth0", "1::2::3", "2606:4700::1::1", ":::", "12345::1", "::ffff:1.2.3", " 8.8.8.8"];
  const yes = ["8.8.8.8", "1.1.1.1", "93.184.216.34", "100.63.255.255", "100.128.0.1", "172.15.255.255", "172.32.0.1", "198.17.255.255", "198.20.0.1", "223.255.255.255", "2606:4700:4700::1111", "2a00:1450:4009:81f::200e", "2001:4860:4860::8888", "2001:200::1", "::ffff:8.8.8.8", "::ffff:808:808", "64:ff9b::808:808", "2620:4f:8001::1"];
  it.each(no)("refuses %j", (ip) => expect(isPublicAddress(ip)).toBe(false));
  it.each(yes)("accepts %j", (ip) => expect(isPublicAddress(ip)).toBe(true));
  it("refuses a non-string", () => expect(isPublicAddress(undefined as unknown as string)).toBe(false));
});

describe("URL shape is refused before any lookup (the exported app functions)", () => {
  const cases: Array<[string, string]> = [
    ["http://example.com/", "not_https"], ["ftp://example.com/", "not_https"], ["https://example.com:8443/", "bad_port"], ["https://example.com:80/", "bad_port"],
    ["https://user@example.com/", "credentials"], ["https://user:pw@example.com/", "credentials"],
    ["https://127.0.0.1/", "ip_literal"], ["https://[::1]/", "ip_literal"], ["https://2130706433/", "ip_literal"], ["https://0x7f.1/", "ip_literal"], ["https://8.8.8.8/", "ip_literal"], ["https://169.254.169.254/latest/meta-data", "ip_literal"],
    ["https://localhost/", "bad_host"], ["https://intranet/", "bad_host"], ["https://printer.local/", "bad_host"], ["https://db.internal/", "bad_host"], ["https://a.localhost/", "bad_host"],
    [`https://${"a".repeat(60)}.${"b".repeat(60)}.${"c".repeat(60)}.${"d".repeat(60)}.${"e".repeat(60)}.com/`, "bad_host"],
    ["https://linkedin.com/in/me", "blocked_host"], ["https://www.linkedin.com/in/me", "blocked_host"], ["https://uk.LinkedIn.com/in/me", "blocked_host"], ["https://linkedin.com./in/me", "blocked_host"],
    ["not a url", "bad_url"], ["", "bad_url"], ["javascript:alert(1)", "not_https"],
  ];
  it.each(cases)("%s -> %s", async (url, reason) => expect(await safeFetchPage(url)).toEqual({ ok: false, reason }));
  it("does not mistake a lookalike for LinkedIn", async () => {
    const r = await safeFetchPage("https://notlinkedin.com:99/");
    expect(r).toEqual({ ok: false, reason: "bad_port" });
  });
  it("talk links: unknown hosts are refused, matching whole host names only", async () => {
    for (const u of ["https://evilyoutube.com/watch?v=1", "https://youtube.com.evil.example/watch?v=1", "https://example.com/x", "https://notvimeo.com/1", "https://ted.com.evil.example/talks/x", "https://sub.youtube.com/x", "https://localhost/x"])
      expect(await fetchTalkLink(u), u).toEqual({ ok: false, reason: "unknown_host" });
    expect(await fetchTalkLink("nonsense")).toEqual({ ok: false, reason: "bad_url" });
    expect(await fetchTalkLink("ftp://youtube.com/x")).toEqual({ ok: false, reason: "bad_url" });
  });
});

// ---------- a real local server behind the injected request function ----------

type Handler = (req: http.IncomingMessage, res: http.ServerResponse) => void;
let server: http.Server, port = 0;
const routes = new Map<string, Handler>();
const seen: Array<{ path: string; host?: string; headers: http.IncomingHttpHeaders }> = [];
let inflight = 0, maxInflight = 0;
const closedPaths: string[] = [];

beforeAll(async () => {
  server = http.createServer((req, res) => {
    seen.push({ path: req.url ?? "", host: req.headers.host, headers: req.headers });
    req.on("close", () => { if (!res.writableFinished) closedPaths.push(req.url ?? ""); });
    inflight++; maxInflight = Math.max(maxInflight, inflight);
    res.on("close", () => { inflight--; });
    const h = routes.get((req.url ?? "").split("?")[0]);
    if (h) h(req, res); else { res.statusCode = 404; res.end(); }
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  port = (server.address() as AddressInfo).port;
});
afterAll(() => { server.closeAllConnections(); server.close(); });

const html = (res: http.ServerResponse, body: string, headers: Record<string, string> = {}) => { res.writeHead(200, { "content-type": "text/html; charset=utf-8", ...headers }); res.end(body); };
const addrs: Record<string, string[]> = {};
const used: { options: http.RequestOptions[] } = { options: [] };
function make(over: Partial<Deps> = {}, hijack?: (o: http.RequestOptions) => http.RequestOptions) {
  const deps: Deps = {
    resolve: async (h) => { const a = addrs[h]; if (!a) throw new Error("ENOTFOUND"); return a.map((address) => ({ address, family: address.includes(":") ? 6 : 4 })); },
    // The test server is on loopback, which the real check refuses; only that one address is let through here.
    isPublic: (ip) => ip === "127.0.0.1" || isPublicAddress(ip),
    now: () => Date.now(), budgetMs: 5000,
    request: (o, cb) => { used.options.push(o); const { protocol: _p, ...rest } = hijack ? hijack(o) : o; return http.request({ ...rest, port }, cb); },
    ...over,
  };
  return createSafeFetch(deps);
}
const page = "<html><head><title>  Ada &amp; Co\n Speaker </title></head><body><h1>Ideas   that <b>travel</b></h1></body></html>";

describe("guarded fetching against a real local server", () => {
  it("reads a page, sends only the plain headers, and connects with a fresh agent through the pinned lookup", async () => {
    addrs["ok.example"] = ["127.0.0.1"];
    routes.set("/", (_q, res) => html(res, page));
    used.options = []; seen.length = 0;
    const r = await make().safeFetchPage("https://ok.example/");
    expect(r).toMatchObject({ ok: true, status: 200, finalUrl: "https://ok.example/", title: "Ada & Co Speaker", h1: "Ideas that travel" });
    const h = seen[0].headers;
    expect(h["accept-encoding"]).toBe("identity");
    expect(h["user-agent"]).toBe("OneBigTalkLinkCheck/1.0");
    expect(h.accept).toBe("text/html");
    expect(h.cookie).toBeUndefined(); expect(h.authorization).toBeUndefined();
    expect(seen[0].host).toMatch(/^ok\.example(:\d+)?$/);
    expect(used.options[0].agent).toBe(false);
    expect((used.options[0] as { servername?: string }).servername).toBe("ok.example");
  });

  it("refuses when ANY resolved address is private, and never contacts the server", async () => {
    addrs["mixed.example"] = ["8.8.8.8", "10.0.0.5"];
    addrs["mixed6.example"] = ["127.0.0.1", "::ffff:7f00:1"];
    seen.length = 0;
    expect(await make().safeFetchPage("https://mixed.example/")).toEqual({ ok: false, reason: "private_address" });
    expect(await make().safeFetchPage("https://mixed6.example/")).toEqual({ ok: false, reason: "private_address" });
    expect(await make().safeFetchPage("https://nxdomain.example/")).toEqual({ ok: false, reason: "dns_failed" });
    addrs["empty.example"] = [];
    expect(await make().safeFetchPage("https://empty.example/")).toEqual({ ok: false, reason: "dns_failed" });
    expect(seen).toHaveLength(0);
  });

  it("the socket connects to the validated address, not to whatever a later lookup says", async () => {
    // The request function ignores our pinned lookup and dials loopback, but the validated address was a public one.
    addrs["rebind.example"] = ["93.184.216.34"];
    seen.length = 0;
    const r = await make({ isPublic: isPublicAddress }, (o) => ({ ...o, lookup: ((_h: string, opts: { all?: boolean }, cb: (...a: unknown[]) => void) => (opts.all ? cb(null, [{ address: "127.0.0.1", family: 4 }]) : cb(null, "127.0.0.1", 4))) as never })).safeFetchPage("https://rebind.example/");
    expect(r).toEqual({ ok: false, reason: "address_mismatch" });
  });

  it("the pinned lookup answers both call shapes", () => {
    const l = pinnedLookup([{ address: "93.184.216.34", family: 4 }, { address: "2606:4700::1", family: 6 }]);
    let got: unknown[] = [];
    l("x.example", { all: true }, (...a: unknown[]) => { got = a; });
    expect(got).toEqual([null, [{ address: "93.184.216.34", family: 4 }, { address: "2606:4700::1", family: 6 }]]);
    l("x.example", { all: false }, (...a: unknown[]) => { got = a; });
    expect(got).toEqual([null, "93.184.216.34", 4]);
    l("x.example", {}, (...a: unknown[]) => { got = a; });
    expect(got).toEqual([null, "93.184.216.34", 4]);
    l("x.example", ((...a: unknown[]) => { got = a; }) as never, undefined as never);
    expect(got).toEqual([null, "93.184.216.34", 4]);
  });

  it("follows up to 3 redirects and re-validates each hop", async () => {
    addrs["a.example"] = ["127.0.0.1"]; addrs["evil.a.example"] = ["169.254.169.254"];
    const to = (loc: string): Handler => (_q, res) => { res.writeHead(302, { location: loc }); res.end(); };
    routes.set("/r0", to("/r1")); routes.set("/r1", to("https://a.example/r2")); routes.set("/r2", to("/final")); routes.set("/final", (_q, res) => html(res, page));
    expect(await make().safeFetchPage("https://a.example/r0")).toMatchObject({ ok: true, finalUrl: "https://a.example/final" });
    routes.set("/r3", to("/final2")); routes.set("/final2", to("/final"));
    expect(await make().safeFetchPage("https://a.example/r0x")).toMatchObject({ ok: false }); // 404, control
    routes.set("/c0", to("/c1")); routes.set("/c1", to("/c2")); routes.set("/c2", to("/c3")); routes.set("/c3", to("/final"));
    expect(await make().safeFetchPage("https://a.example/c0")).toEqual({ ok: false, reason: "too_many_redirects" });
    routes.set("/p", to("https://evil.a.example/latest/meta-data")); seen.length = 0;
    expect(await make().safeFetchPage("https://a.example/p")).toEqual({ ok: false, reason: "private_address" });
    expect(seen.map((s) => s.path)).toEqual(["/p"]);
    routes.set("/lp", to("http://a.example/")); expect(await make().safeFetchPage("https://a.example/lp")).toEqual({ ok: false, reason: "not_https" });
    routes.set("/lp2", to("https://127.0.0.1/")); expect(await make().safeFetchPage("https://a.example/lp2")).toEqual({ ok: false, reason: "ip_literal" });
    routes.set("/lp3", to("https://a.example:8080/")); expect(await make().safeFetchPage("https://a.example/lp3")).toEqual({ ok: false, reason: "bad_port" });
    routes.set("/li", to("https://www.linkedin.com/in/x")); expect(await make().safeFetchPage("https://a.example/li")).toEqual({ ok: false, reason: "blocked_host" });
    routes.set("/nl", (_q, res) => { res.writeHead(302); res.end(); }); expect(await make().safeFetchPage("https://a.example/nl")).toEqual({ ok: false, reason: "bad_redirect" });
  });

  it("never follows a meta refresh", async () => {
    routes.set("/meta", (_q, res) => html(res, '<html><head><meta http-equiv="refresh" content="0;url=https://evil.example/"><title>Stay</title></head></html>'));
    seen.length = 0;
    expect(await make().safeFetchPage("https://a.example/meta")).toMatchObject({ ok: true, title: "Stay" });
    expect(seen).toHaveLength(1);
  });

  it("refuses wrong types, compression, error statuses and over-size bodies", async () => {
    routes.set("/json", (_q, res) => { res.writeHead(200, { "content-type": "application/json" }); res.end("{}"); });
    routes.set("/gz", (_q, res) => html(res, "x", { "content-encoding": "gzip" }));
    routes.set("/id", (_q, res) => html(res, page, { "content-encoding": "identity" }));
    routes.set("/500", (_q, res) => { res.statusCode = 500; res.end("boom"); });
    routes.set("/big", (_q, res) => { res.writeHead(200, { "content-type": "text/html" }); res.write("<title>x</title>"); res.end("a".repeat(512 * 1024 + 10)); });
    routes.set("/bigchunked", (_q, res) => { res.writeHead(200, { "content-type": "text/html", "transfer-encoding": "chunked" }); const t = setInterval(() => { if (res.destroyed) return clearInterval(t); res.write("a".repeat(100 * 1024)); }, 1); res.on("close", () => clearInterval(t)); });
    routes.set("/exact", (_q, res) => html(res, "<title>t</title>" + " ".repeat(512 * 1024 - 16)));
    const f = make();
    expect(await f.safeFetchPage("https://a.example/json")).toEqual({ ok: false, reason: "not_html" });
    expect(await f.safeFetchPage("https://a.example/gz")).toEqual({ ok: false, reason: "bad_encoding" });
    expect(await f.safeFetchPage("https://a.example/id")).toMatchObject({ ok: true });
    expect(await f.safeFetchPage("https://a.example/500")).toEqual({ ok: false, reason: "http_status" });
    expect(await f.safeFetchPage("https://a.example/big")).toEqual({ ok: false, reason: "too_large" });
    expect(await f.safeFetchPage("https://a.example/bigchunked")).toEqual({ ok: false, reason: "too_large" });
    expect(await f.safeFetchPage("https://a.example/exact")).toMatchObject({ ok: true, title: "t" });
  });

  it("a slow server hits the total budget and the request really stops", async () => {
    routes.set("/slow", (_q, res) => { res.writeHead(200, { "content-type": "text/html" }); res.write("<title>s"); /* never ends */ });
    routes.set("/silent", () => { /* never answers */ });
    closedPaths.length = 0;
    const f = make({ budgetMs: 300 });
    const t0 = Date.now();
    expect(await f.safeFetchPage("https://a.example/slow")).toEqual({ ok: false, reason: "timeout" });
    expect(await f.safeFetchPage("https://a.example/silent")).toEqual({ ok: false, reason: "timeout" });
    expect(Date.now() - t0).toBeLessThan(1500);
    await new Promise((r) => setTimeout(r, 100));
    expect(closedPaths).toEqual(expect.arrayContaining(["/slow", "/silent"]));
  });

  it("the budget spans every redirect hop, not each hop alone", async () => {
    const stall = (loc: string): Handler => (_q, res) => { setTimeout(() => { res.writeHead(302, { location: loc }); res.end(); }, 150); };
    routes.set("/s0", stall("/s1")); routes.set("/s1", stall("/s2")); routes.set("/s2", stall("/s3")); routes.set("/s3", (_q, res) => html(res, page));
    expect(await make({ budgetMs: 400 }).safeFetchPage("https://a.example/s0")).toEqual({ ok: false, reason: "timeout" });
  });

  it("DNS that never answers times out", async () => {
    const f = make({ budgetMs: 200, resolve: () => new Promise(() => {}) });
    const t0 = Date.now();
    expect(await f.safeFetchPage("https://hang.example/")).toEqual({ ok: false, reason: "timeout" });
    expect(Date.now() - t0).toBeLessThan(1000);
  });

  it("uses the injected clock for the budget", async () => {
    let t = 0;
    const f = make({ now: () => (t += 10_000) }); // every look at the clock is 10 s later
    expect(await f.safeFetchPage("https://a.example/")).toEqual({ ok: false, reason: "timeout" });
  });

  it("returns no request details or stack in a failure", async () => {
    const r = await make({ request: () => { throw new Error("secret-token at /etc/passwd"); } }).safeFetchPage("https://a.example/");
    expect(r).toEqual({ ok: false, reason: "network" });
    expect(JSON.stringify(r)).not.toMatch(/secret|passwd|at /);
  });
});

describe("talk links through oEmbed", () => {
  it("reads title and author over the guarded path with the member's link as an encoded value", async () => {
    addrs["www.youtube.com"] = ["127.0.0.1"]; addrs["vimeo.com"] = ["127.0.0.1"]; addrs["www.ted.com"] = ["127.0.0.1"];
    routes.set("/oembed", (_q, res) => { res.writeHead(200, { "content-type": "application/json; charset=utf-8" }); res.end(JSON.stringify({ title: "Why  Cities\u0007 Sing", author_name: "Ada &amp; Co" })); });
    routes.set("/api/oembed.json", (_q, res) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ title: "V", author_name: "Vee" })); });
    routes.set("/services/v1/oembed.json", (_q, res) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ title: "T" })); });
    seen.length = 0;
    const f = make();
    const member = "https://youtu.be/abc?t=5&x=y z";
    expect(await f.fetchTalkLink(member)).toEqual({ ok: true, host: "youtu.be", title: "Why Cities Sing", author: "Ada & Co" });
    expect(seen[0].host).toMatch(/^www\.youtube\.com(:\d+)?$/);
    const qs = new URL("https://x" + seen[0].path).searchParams;
    expect(qs.get("url")).toBe(new URL(member).toString());
    expect(seen[0].path).not.toContain("&x=y"); // the member's own ampersand cannot become a parameter
    expect(seen[0].headers.accept).toBe("application/json");
    expect(await f.fetchTalkLink("https://vimeo.com/123")).toMatchObject({ ok: true, title: "V", author: "Vee" });
    expect(await f.fetchTalkLink("https://www.ted.com/talks/x")).toMatchObject({ ok: true, title: "T", author: "" });
  });
  it("refuses a non-JSON answer, bad JSON, an oversize answer, and a redirect into a private address", async () => {
    routes.set("/oembed", (_q, res) => html(res, "<html>"));
    expect(await make().fetchTalkLink("https://youtu.be/a")).toEqual({ ok: false, reason: "not_json" });
    routes.set("/oembed", (_q, res) => { res.writeHead(200, { "content-type": "application/json" }); res.end("{nope"); });
    expect(await make().fetchTalkLink("https://youtu.be/a")).toEqual({ ok: false, reason: "not_json" });
    routes.set("/oembed", (_q, res) => { res.writeHead(200, { "content-type": "application/json" }); res.end(" ".repeat(600 * 1024)); });
    expect(await make().fetchTalkLink("https://youtu.be/a")).toEqual({ ok: false, reason: "too_large" });
    addrs["evil.youtube.com"] = ["10.0.0.9"];
    routes.set("/oembed", (_q, res) => { res.writeHead(302, { location: "https://evil.youtube.com/x" }); res.end(); });
    expect(await make().fetchTalkLink("https://youtu.be/a")).toEqual({ ok: false, reason: "private_address" });
    routes.set("/oembed", (_q, res) => { res.writeHead(302, { location: "https://elsewhere.example/x" }); res.end(); });
    expect(await make().fetchTalkLink("https://youtu.be/a")).toEqual({ ok: false, reason: "left_site" });
  });
});

describe("safeFetchPages", () => {
  it("removes duplicates, reads at most 5, two at a time, keeps order", async () => {
    addrs["p.example"] = ["127.0.0.1"];
    for (let i = 0; i < 8; i++) routes.set(`/n${i}`, (_q, res) => setTimeout(() => html(res, `<title>P${i}</title>`), 60));
    inflight = 0; maxInflight = 0; seen.length = 0;
    const u = (i: number) => `https://p.example/n${i}`;
    const out = await make().safeFetchPages([u(0), u(1), u(0), u(2), u(3), u(4), u(5), u(6)]);
    expect(out.map((r) => (r.ok ? r.title : r.reason))).toEqual(["P0", "P1", "P2", "P3", "P4", "too_many_pages", "too_many_pages"]);
    expect(seen).toHaveLength(5);
    expect(maxInflight).toBeLessThanOrEqual(2);
    expect(maxInflight).toBe(2);
  });
  it("answers an empty list", async () => expect(await make().safeFetchPages([])).toEqual([]));
  it("gives a refusal for a bad link without stopping the others", async () => {
    const out = await make().safeFetchPages(["http://p.example/n0", "https://p.example/n1"]);
    expect(out[0]).toEqual({ ok: false, reason: "not_https" });
    expect(out[1]).toMatchObject({ ok: true, title: "P1" });
  });
});

describe("extraction", () => {
  it("ignores script, style, noscript and comments, and reads the fields", () => {
    const r = extractPage(`<!doctype html><html><head><title>T</title><meta name="description" content="Desc &quot;q&quot;"><meta property="og:title" content="OG T"><meta property="og:description" content='OG D'>
      <style>h1{content:"<h1>fake</h1>"}</style><script>var a="<a href=x>evil</a><title>bad</title>";</script></head>
      <body><!-- <a>hidden</a><h1>nope</h1> --><noscript><a>nojs</a></noscript><h1>Real <i>one</i></h1><h1>Second</h1>
      <a href="/talks">Talks</a><a href=/press class=x>Press &amp; media</a><a><span>Contact</span> me</a><a href="/e"></a></body></html>`);
    expect(r).toEqual({ title: "T", description: 'Desc "q"', ogTitle: "OG T", ogDescription: "OG D", h1: "Real one", linkTexts: ["Talks", "Press & media", "Contact me"] });
  });
  it("decodes numeric entities, strips control characters, collapses whitespace, keeps a lone & as text", () => {
    const r = extractPage("<title>A&#65;&#x42;\u0000\u0001 &nbsp;\t x &lt;b&gt; AT&T &#0; &#xD800; &bogus; &</title>");
    expect(r.title).toBe("AAB x <b> AT&T &bogus; &");
  });
  it("cuts every field to 300 characters and keeps at most 60 link texts", () => {
    const long = "x".repeat(900);
    const links = Array.from({ length: 100 }, (_, i) => `<a href="/${i}">L${i}</a>`).join("");
    const r = extractPage(`<title>${long}</title><meta name=description content="${long}"><meta property=og:title content="${long}"><h1>${long}</h1>${links}`);
    expect([r.title, r.description, r.ogTitle, r.h1].every((s) => s.length === 300)).toBe(true);
    expect(r.linkTexts).toHaveLength(60);
    expect(r.linkTexts[59]).toBe("L59");
    expect(extractPage(`<title>${"😀".repeat(400)}</title>`).title).toBe("😀".repeat(150));
  });
  it("copes with broken markup without throwing", () => {
    for (const s of ["", "<", "<a", "<a href=\"x", "<title>x", "<!--", "<script>", "</", "<<<>>>", "<h1><a>t", "<meta content=x>"]) expect(() => extractPage(s), s).not.toThrow();
    expect(extractPage("<h1><a>t").h1).toBe("t");
  });
  it("finishes fast when one attribute is as long as the page and full of ampersands", () => {
    const started = Date.now();
    extractPage(`<meta name="description" content="${"&".repeat(500_000)}">`);
    expect(Date.now() - started).toBeLessThan(1000);
  });
  it("keeps its place after letters that get longer in lower case", () => {
    expect(extractPage(`<p>${"\u0130".repeat(50)}</p><title>Real title</title>`).title).toBe("Real title");
  });
  it("finishes fast on large hostile pages", () => {
    const size = 512 * 1024;
    const pages = [
      "<a ".repeat(size / 3), "<a href=\"".repeat(size / 9), "<!--".repeat(size / 4), "<script>".repeat(size / 8), "<title>".repeat(size / 7),
      "&".repeat(size), "&#x".repeat(size / 3), "&amp".repeat(size / 4), "<a>".repeat(size / 3) + "x".repeat(1000), "<".repeat(size), "<a b=".repeat(size / 5), "<p ".repeat(size / 3) + '"',
      "a ".repeat(size / 2), "<h1><a>".repeat(size / 7), "<meta name=description content=".repeat(size / 31),
    ];
    for (const p of pages) {
      const t0 = Date.now();
      extractPage(p);
      expect(Date.now() - t0, p.slice(0, 12)).toBeLessThan(1000);
    }
  });
});

describe("onSite: one website, never a shared ending", () => {
  it.each([["example.com", "example.com"], ["www.example.com", "example.com"], ["example.com", "www.example.com"], ["blog.example.com", "example.com"], ["blog.example.com", "www.example.com"], ["EXAMPLE.com.", "example.com"], ["www.amara.co.uk", "amara.co.uk"], ["blog.amara.co.uk", "amara.co.uk"], ["www.amara.github.io", "amara.github.io"]])("%s is on %s", (host, site) => expect(onSite(host, site)).toBe(true));
  it.each([["other.com", "example.com"], ["notexample.com", "example.com"], ["example.com.evil.net", "example.com"], ["example.com", "blog.example.com"], ["shop.example.com", "blog.example.com"], ["amara.co.uk", "co.uk"], ["amara.com.au", "com.au"], ["amara.github.io", "github.io"], ["amara.wordpress.com", "wordpress.com"], ["wordpress.com", "amara.wordpress.com"], ["other.co.uk", "amara.co.uk"], ["example.com", "com"], ["", "example.com"], ["example.com", ""]])("%s is not on %s", (host, site) => expect(onSite(host, site)).toBe(false));
  it("knows shared endings", () => { for (const h of ["com", "co.uk", "org.uk", "com.au", "vercel.app", "blogspot.com"]) expect(isSharedSuffix(h), h).toBe(true); for (const h of ["example.com", "amara.uk", "amara.co.uk"]) expect(isSharedSuffix(h), h).toBe(false); });
});

describe("redirects stay on the site and count as requests", () => {
  const to = (loc: string): Handler => (_q, res) => { res.writeHead(301, { location: loc }); res.end(); };
  beforeAll(() => {
    for (const h of ["s.example", "www.s.example", "blog.s.example", "other.example", "www.youtube.com"]) addrs[h] = ["127.0.0.1"];
    for (let i = 0; i < 4; i++) routes.set(`/ok${i}`, (_q, res) => html(res, `<title>K${i}</title>`));
    routes.set("/www", to("https://www.s.example/ok0"));
    routes.set("/away", to("https://other.example/ok0"));
    for (let i = 0; i < 4; i++) routes.set(`/hop${i}`, to(`/ok${i}`));
    routes.set("/oembed", (_q, res) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ title: "A talk", author_name: "Amara" })); });
  });
  it("follows a move to www. or a host under the site, and refuses another site without opening it", async () => {
    expect(await make().safeFetchPage("https://s.example/www")).toMatchObject({ ok: true, finalUrl: "https://www.s.example/ok0" });
    seen.length = 0;
    expect(await make().safeFetchPage("https://s.example/away")).toEqual({ ok: false, reason: "left_site" });
    expect(seen.map((r) => r.path)).toEqual(["/away"]);
  });
  it("a page on a part of the site may lead to the rest of it, and a page of another site is refused outright", async () => {
    routes.set("/up", to("https://s.example/ok1"));
    const out = await make().safeFetchPages(["https://www.s.example/ok0", "https://blog.s.example/up", "https://other.example/ok2"]);
    expect(out.map((r) => (r.ok ? r.title : r.reason))).toEqual(["K0", "K1", "left_site"]);
  });
  it("sends 5 requests at most for the whole list, however many pages redirect", async () => {
    seen.length = 0;
    const out = await make().safeFetchPages([0, 1, 2, 3].map((i) => `https://s.example/hop${i}`));
    expect(seen).toHaveLength(5);
    expect(out[0]).toMatchObject({ ok: true, title: "K0" });
    expect(out[3]).toEqual({ ok: false, reason: "too_many_pages" });
  });
  it("shares one count with the talk link, which keeps its turn when it is asked for first", async () => {
    seen.length = 0;
    const f = make(), requests = newRequestBudget();
    const talk = f.fetchTalkLink("https://youtu.be/a", requests), pages = f.safeFetchPages([0, 1, 2, 3].map((i) => `https://s.example/hop${i}`), requests);
    expect(await talk).toMatchObject({ ok: true, title: "A talk" });
    await pages;
    expect(seen).toHaveLength(5);
    expect(requests.left).toBe(0);
  });
  it("four direct pages and a talk link still fit", async () => {
    const f = make(), requests = newRequestBudget();
    const [talk, pages] = await Promise.all([f.fetchTalkLink("https://youtu.be/a", requests), f.safeFetchPages([0, 1, 2, 3].map((i) => `https://s.example/ok${i}`), requests)]);
    expect(talk.ok && pages.every((p) => p.ok)).toBe(true);
  });
});
