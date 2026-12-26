// Reads one public page a member pasted, and must never be steered into our own network (SSRF).
// Every rule is enforced here, in one place: https only, public addresses only (all of them), the socket connects to the
// address that was validated, redirects are re-checked by hand and never leave the site they started on, one 5 second budget
// covers everything, one check makes 5 requests at most with redirects counted, and the body is capped at a real 512 KB. Only a few extracted fields leave this file, never raw HTML, request details or stack traces.
import https from "node:https";
import dns from "node:dns";
import type { ClientRequest, IncomingMessage } from "node:http";
import type { LookupAddress } from "node:dns";
import { onSite } from "./sameSite";

export const MAX_PAGES_PER_CHECK = 5;
/** What one check may still send. Every request takes one, a followed redirect included. */
export interface RequestBudget { left: number }
export const newRequestBudget = (): RequestBudget => ({ left: MAX_PAGES_PER_CHECK });
const MAX_BYTES = 512 * 1024, MAX_REDIRECTS = 3, BUDGET_MS = 5000, FIELD_MAX = 300, LINKS_MAX = 60, PARALLEL = 2;
const USER_AGENT = "OneBigTalkLinkCheck/1.0";

export type FailReason =
  | "bad_url" | "not_https" | "bad_port" | "credentials" | "bad_host" | "ip_literal" | "blocked_host"
  | "dns_failed" | "private_address" | "address_mismatch" | "too_many_redirects" | "bad_redirect" | "left_site"
  | "http_status" | "not_html" | "not_json" | "bad_encoding" | "too_large" | "timeout" | "network"
  | "too_many_pages" | "unknown_host";
export type PageResult =
  | { ok: true; finalUrl: string; status: number; title: string; description: string; ogTitle: string; ogDescription: string; h1: string; linkTexts: string[] }
  | { ok: false; reason: FailReason };
export type TalkResult = { ok: true; host: string; title: string; author: string } | { ok: false; reason: FailReason };

// ---------- addresses (numeric maths, deny by default) ----------

function parseV4(s: string): number | null {
  const parts = s.split(".");
  if (parts.length !== 4) return null;
  let n = 0;
  for (const p of parts) {
    if (!/^(0|[1-9][0-9]{0,2})$/.test(p)) return null; // no leading zeros: "010" is read differently by different tools
    const v = Number(p);
    if (v > 255) return null;
    n = n * 256 + v;
  }
  return n;
}
const V4_DENY: Array<[string, number]> = [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12],
  ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15],
  ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4], ["255.255.255.255", 32],
];
const V4_RANGES = V4_DENY.map(([a, bits]) => { const base = parseV4(a) as number, size = 2 ** (32 - bits); return [base, base + size - 1] as const; });
const publicV4 = (n: number) => !V4_RANGES.some(([lo, hi]) => n >= lo && n <= hi);

function parseV6(input: string): number[] | null {
  if (input.includes("%") || input.length > 45) return null;
  let s = input.toLowerCase(), tail: number[] = [];
  const dot = s.lastIndexOf(".");
  if (dot >= 0) { // embedded dotted quad in the last 32 bits
    const colon = s.lastIndexOf(":");
    const v4 = parseV4(s.slice(colon + 1));
    if (v4 === null) return null;
    tail = [Math.floor(v4 / 65536), v4 % 65536];
    s = s.slice(0, colon + 1) + "0:0"; // placeholder groups, replaced below
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const toGroups = (h: string) => (h === "" ? [] : h.split(":"));
  const head = toGroups(halves[0]), back = halves.length === 2 ? toGroups(halves[1]) : [];
  const all = [...head, ...back];
  if (all.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return null;
  const nums = (g: string[]) => g.map((x) => parseInt(x, 16));
  let groups: number[];
  if (halves.length === 2) {
    const fill = 8 - all.length;
    if (fill < 1) return null; // "::" must stand for at least one group
    groups = [...nums(head), ...Array<number>(fill).fill(0), ...nums(back)];
  } else {
    if (head.length !== 8) return null;
    groups = nums(head);
  }
  if (groups.length !== 8) return null;
  if (tail.length) { groups[6] = tail[0]; groups[7] = tail[1]; }
  return groups;
}
const v4From = (hi: number, lo: number) => hi * 65536 + lo;

/** True only for a globally routable unicast address. Anything that does not parse is not public. */
export function isPublicAddress(ip: string): boolean {
  if (typeof ip !== "string") return false;
  const v4 = parseV4(ip);
  if (v4 !== null) return publicV4(v4);
  const g = parseV6(ip);
  if (!g) return false;
  const zero = (from: number, to: number) => g.slice(from, to).every((x) => x === 0);
  if (zero(0, 5) && g[5] === 0xffff) return publicV4(v4From(g[6], g[7])); // IPv4-mapped
  if (g[0] === 0x64 && g[1] === 0xff9b && zero(2, 6)) return publicV4(v4From(g[6], g[7])); // NAT64 64:ff9b::/96
  if ((g[0] & 0xe000) !== 0x2000) return false; // only 2000::/3 is global unicast
  if (g[0] === 0x2001 && g[1] <= 0x01ff) return false; // 2001::/23: Teredo, benchmarking, ORCHID, other special blocks
  if (g[0] === 0x2001 && g[1] === 0x0db8) return false; // documentation
  if (g[0] === 0x2002) return false; // 6to4
  if (g[0] === 0x3fff && g[1] <= 0x0fff) return false; // 3fff::/20 documentation
  if (g[0] === 0x2620 && g[1] === 0x004f && g[2] === 0x8000) return false; // AS112 direct delegation
  return true;
}
// Canonical text, so "::ffff:7f00:1" and "::FFFF:127.0.0.1" compare equal.
function canon(ip: string | undefined): string | null {
  if (!ip) return null;
  const g = parseV6(ip);
  if (g) return g.map((x) => x.toString(16)).join(":");
  const v4 = parseV4(ip);
  return v4 === null ? null : `v4:${v4}`;
}
function canonOf(ip: string | undefined): string | null {
  const c = canon(ip);
  if (c && c.startsWith("0:0:0:0:0:ffff:")) { const g = parseV6(ip as string) as number[]; return `v4:${v4From(g[6], g[7])}`; }
  return c;
}

// ---------- the guarded fetch core ----------

export interface Deps {
  resolve: (host: string) => Promise<Array<{ address: string; family: number }>>;
  request: (options: https.RequestOptions, cb: (res: IncomingMessage) => void) => ClientRequest;
  now: () => number;
  isPublic: (ip: string) => boolean;
  budgetMs: number;
}
const realDeps: Deps = {
  resolve: (host) => dns.promises.lookup(host, { all: true, verbatim: true }),
  request: (o, cb) => https.request(o, cb),
  now: () => Date.now(),
  isPublic: isPublicAddress,
  budgetMs: BUDGET_MS,
};

type Fail = { ok: false; reason: FailReason };
const fail = (reason: FailReason): Fail => ({ ok: false, reason });
class Stop extends Error { constructor(readonly reason: FailReason) { super(reason); } }

function checkUrl(raw: string): URL | Fail {
  let u: URL;
  try { u = new URL(raw.trim()); } catch { return fail("bad_url"); }
  if (u.protocol !== "https:") return fail("not_https");
  if (u.username || u.password) return fail("credentials");
  if (u.port !== "" && u.port !== "443") return fail("bad_port");
  const host = u.hostname.endsWith(".") ? u.hostname.slice(0, -1) : u.hostname;
  if (!host || host.length > 253) return fail("bad_host");
  if (host.startsWith("[") || host.includes(":") || parseV4(host) !== null) return fail("ip_literal");
  const labels = host.split(".");
  if (/^[0-9]+$/.test(labels[labels.length - 1]) || /^0x[0-9a-f]*$/i.test(labels[labels.length - 1])) return fail("ip_literal"); // 2130706433, 0x7f.1 and friends
  if (host === "linkedin.com" || host.endsWith(".linkedin.com")) return fail("blocked_host");
  if (labels.length < 2 || host === "localhost" || /\.(local|internal|localhost)$/.test(host)) return fail("bad_host");
  return u;
}

// The socket may only connect to an address we already validated. Node may ask with all:true and wants an array.
export function pinnedLookup(addresses: Array<{ address: string; family: number }>) {
  return (_host: string, options: unknown, cb: (...args: any[]) => void) => { // eslint-disable-line @typescript-eslint/no-explicit-any
    const callback = typeof options === "function" ? (options as typeof cb) : cb;
    const wantsAll = typeof options === "object" && options !== null && (options as { all?: boolean }).all === true;
    if (wantsAll) callback(null, addresses.map((a) => ({ address: a.address, family: a.family })) as LookupAddress[]);
    else callback(null, addresses[0].address, addresses[0].family);
  };
}

function createCore(deps: Deps) {
  /** One guarded GET, redirects by hand. Returns the body text or a reason. One time budget for all of it. The first
   * request is taken from `requests` before anything is awaited, so whoever is called first is sure of its turn. */
  return async function guardedGet(start: string, accept: string, kind: "html" | "json", requests: RequestBudget, site?: string): Promise<{ ok: true; finalUrl: string; status: number; body: string } | Fail> {
    const deadline = deps.now() + deps.budgetMs;
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), deps.budgetMs);
    const aborted = new Promise<never>((_, rej) => ac.signal.addEventListener("abort", () => rej(new Stop("timeout")), { once: true }));
    aborted.catch(() => {});
    const race = <T,>(p: Promise<T>) => Promise.race([p, aborted]);
    try {
      let current = start, home = site;
      for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
        if (deps.now() >= deadline) throw new Stop("timeout");
        const parsed = checkUrl(current);
        if (!(parsed instanceof URL)) throw new Stop(parsed.reason);
        home ??= parsed.hostname;
        if (!onSite(parsed.hostname, home)) throw new Stop("left_site");
        if (requests.left < 1) throw new Stop("too_many_pages");
        requests.left--;
        let found: Array<{ address: string; family: number }>;
        try { found = await race(deps.resolve(parsed.hostname)); } catch (e) { throw e instanceof Stop ? e : new Stop("dns_failed"); }
        if (!found.length) throw new Stop("dns_failed");
        if (found.some((a) => !deps.isPublic(a.address))) throw new Stop("private_address"); // any one bad address refuses the lot
        const res = await race(requestOnce(deps, parsed, found, accept, ac.signal));
        const code = res.statusCode ?? 0;
        if (code >= 300 && code < 400) {
          const loc = res.headers.location;
          res.resume(); res.destroy();
          if (!loc) throw new Stop("bad_redirect");
          if (hop === MAX_REDIRECTS) throw new Stop("too_many_redirects");
          try { current = new URL(loc, parsed).toString(); } catch { throw new Stop("bad_redirect"); }
          continue;
        }
        if (code < 200 || code >= 300) { res.destroy(); throw new Stop("http_status"); }
        const enc = String(res.headers["content-encoding"] ?? "").trim().toLowerCase();
        if (enc && enc !== "identity") { res.destroy(); throw new Stop("bad_encoding"); }
        const type = String(res.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();
        const typeOk = kind === "html" ? type === "text/html" : type === "application/json" || (type.startsWith("application/") && type.endsWith("+json"));
        if (!typeOk) { res.destroy(); throw new Stop(kind === "html" ? "not_html" : "not_json"); }
        const declared = Number(res.headers["content-length"]);
        if (Number.isFinite(declared) && declared > MAX_BYTES) { res.destroy(); throw new Stop("too_large"); }
        const body = await race(readBody(res));
        return { ok: true, finalUrl: parsed.toString(), status: code, body };
      }
      throw new Stop("too_many_redirects");
    } catch (e) {
      return fail(e instanceof Stop ? e.reason : "network");
    } finally {
      clearTimeout(timer);
      ac.abort(); // really stops any request or body still open
    }
  };
}

function requestOnce(deps: Deps, u: URL, validated: Array<{ address: string; family: number }>, accept: string, signal: AbortSignal): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    const allowed = new Set(validated.map((a) => canonOf(a.address)));
    let req: ClientRequest;
    const mismatch = (addr: string | undefined) => { const c = canonOf(addr); return !c || !allowed.has(c); };
    try {
      req = deps.request({
        protocol: "https:", method: "GET", host: u.hostname, servername: u.hostname, port: 443, path: u.pathname + u.search,
        headers: { "User-Agent": USER_AGENT, Accept: accept, "Accept-Encoding": "identity", Connection: "close" },
        agent: false, // a fresh connection every time, so a pooled socket cannot skip the check
        lookup: pinnedLookup(validated) as unknown as https.RequestOptions["lookup"],
      }, (res) => {
        if (mismatch(res.socket?.remoteAddress)) { res.destroy(); reject(new Stop("address_mismatch")); return; }
        resolve(res);
      });
    } catch { reject(new Stop("network")); return; }
    req.on("socket", (s) => {
      const check = () => { if (mismatch(s.remoteAddress)) { req.destroy(); reject(new Stop("address_mismatch")); } };
      if (s.connecting) s.once("connect", check); else check();
    });
    req.on("error", () => reject(new Stop("network")));
    signal.addEventListener("abort", () => { req.destroy(); reject(new Stop("timeout")); }, { once: true });
    req.end();
  });
}

function readBody(res: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    res.on("data", (c: Buffer) => {
      size += c.length;
      if (size > MAX_BYTES) { res.destroy(); reject(new Stop("too_large")); return; }
      chunks.push(c);
    });
    res.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    res.on("error", () => reject(new Stop("network")));
    res.on("close", () => reject(new Stop("network"))); // a no-op once resolved
  });
}

// ---------- extraction (one linear pass, no backtracking regex on page text) ----------

const TEXT_CAP = 4000; // enough to cut at 300 after whitespace collapse, small enough to bound memory and time
const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", mdash: "-", ndash: "-", hellip: "...", rsquo: "'", lsquo: "'", rdquo: '"', ldquo: '"', copy: "(c)", reg: "(R)", trade: "TM", middot: "." };
function decodeEntities(s: string): string {
  if (s.indexOf("&") < 0) return s;
  let out = "";
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch !== "&") { out += ch; continue; }
    const end = s.indexOf(";", i + 1);
    if (end < 0 || end - i > 10) { out += ch; continue; } // bounded look-ahead keeps this linear
    const name = s.slice(i + 1, end);
    let rep: string | undefined;
    if (name[0] === "#") {
      const hex = name[1] === "x" || name[1] === "X";
      const digits = name.slice(hex ? 2 : 1);
      if (digits && (hex ? /^[0-9a-fA-F]+$/ : /^[0-9]+$/).test(digits)) {
        const cp = parseInt(digits, hex ? 16 : 10);
        rep = cp > 0 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff) ? String.fromCodePoint(cp) : " ";
      }
    } else rep = NAMED[name.toLowerCase()];
    if (rep === undefined) { out += ch; continue; }
    out += rep; i = end;
  }
  return out;
}
/** Decode, drop control characters, collapse whitespace, cut to 300 characters. */
function clean(raw: string): string {
  // Cut before decoding: an attribute can be as long as the page, and decoding looks ahead from every "&".
  const s = decodeEntities(raw.slice(0, TEXT_CAP));
  let out = "", space = false;
  for (let i = 0; i < s.length && out.length < FIELD_MAX + 2; i++) {
    const c = s.charCodeAt(i);
    const isSpace = c === 32 || c === 9 || c === 10 || c === 13 || c === 12 || c === 11 || c === 0xa0 || c === 0x2028 || c === 0x2029 || c === 0x3000 || (c >= 0x2000 && c <= 0x200a);
    if (isSpace) { space = out.length > 0; continue; }
    if (c < 32 || (c >= 0x7f && c <= 0x9f) || (c >= 0x200b && c <= 0x200f) || (c >= 0x202a && c <= 0x202e) || (c >= 0x2066 && c <= 0x2069) || c === 0xfeff) continue;
    if (space) { out += " "; space = false; }
    out += s[i];
  }
  if (out.length > FIELD_MAX) { out = out.slice(0, FIELD_MAX); const last = out.charCodeAt(out.length - 1); if (last >= 0xd800 && last <= 0xdbff) out = out.slice(0, -1); }
  return out;
}

const isNameChar = (c: number) => (c >= 97 && c <= 122) || (c >= 65 && c <= 90) || (c >= 48 && c <= 57) || c === 45 || c === 58;
const isWs = (c: number) => c === 32 || c === 9 || c === 10 || c === 13 || c === 12;
const RAW = new Set(["script", "style", "noscript"]);

export function extractPage(html: string): { title: string; description: string; ogTitle: string; ogDescription: string; h1: string; linkTexts: string[] } {
  // Only A to Z are lowered: toLowerCase() turns some letters into two, and every position after them would be off.
  const lower = html.replace(/[A-Z]+/g, (m) => m.toLowerCase()), n = html.length;
  let title = "", description = "", ogTitle = "", ogDescription = "", h1 = "";
  const links: string[] = [];
  let mode: "" | "title" | "h1" | "a" = "", buf = "", h1Done = false, titleDone = false, pos = 0;
  const flush = () => {
    if (mode === "title" && !titleDone) { title = clean(buf); titleDone = true; }
    else if (mode === "h1" && !h1Done) { h1 = clean(buf); h1Done = true; }
    else if (mode === "a") { const t = clean(buf); if (t && links.length < LINKS_MAX) links.push(t); }
    mode = ""; buf = "";
  };
  const addText = (t: string) => { if (mode && buf.length < TEXT_CAP) buf += t.length > TEXT_CAP ? t.slice(0, TEXT_CAP) : t; };
  while (pos < n) {
    const lt = html.indexOf("<", pos);
    if (lt < 0) { addText(html.slice(pos)); break; }
    if (lt > pos) addText(html.slice(pos, lt));
    if (lower.startsWith("<!--", lt)) { const e = html.indexOf("-->", lt + 4); if (e < 0) break; pos = e + 3; continue; }
    const next = lt + 1 < n ? html.charCodeAt(lt + 1) : 0;
    const closing = next === 47;
    let p = lt + (closing ? 2 : 1);
    const nameStart = p;
    while (p < n && isNameChar(html.charCodeAt(p))) p++;
    if (p === nameStart || (!closing && !((next >= 97 && next <= 122) || (next >= 65 && next <= 90)))) { // "<!doctype", "<?xml", stray "<"
      if (next === 33 || next === 63) { const e = html.indexOf(">", lt + 1); if (e < 0) break; pos = e + 1; } else { addText("<"); pos = lt + 1; }
      continue;
    }
    const name = lower.slice(nameStart, p);
    // attributes, honouring quotes; one forward scan to the closing ">"
    const attrs: Record<string, string> = {};
    if (!closing) {
      while (p < n) {
        while (p < n && (isWs(html.charCodeAt(p)) || html.charCodeAt(p) === 47)) p++;
        if (p >= n) break;
        if (html.charCodeAt(p) === 62) break;
        const aStart = p;
        while (p < n && !isWs(html.charCodeAt(p)) && html.charCodeAt(p) !== 61 && html.charCodeAt(p) !== 62 && html.charCodeAt(p) !== 47) p++;
        const aName = lower.slice(aStart, p);
        while (p < n && isWs(html.charCodeAt(p))) p++;
        let val = "";
        if (p < n && html.charCodeAt(p) === 61) {
          p++;
          while (p < n && isWs(html.charCodeAt(p))) p++;
          const q = html.charCodeAt(p);
          if (q === 34 || q === 39) { const e = html.indexOf(html[p], p + 1); if (e < 0) { p = n; break; } val = html.slice(p + 1, e); p = e + 1; }
          else { const vs = p; while (p < n && !isWs(html.charCodeAt(p)) && html.charCodeAt(p) !== 62) p++; val = html.slice(vs, p); }
        }
        if (aName && !(aName in attrs) && Object.keys(attrs).length < 40) attrs[aName] = val;
      }
    } else { const e = html.indexOf(">", p); p = e < 0 ? n : e; }
    if (p >= n) break;
    pos = p + 1;
    if (closing) {
      if ((name === "title" && mode === "title") || (name === "h1" && mode === "h1") || (name === "a" && mode === "a")) flush();
      continue;
    }
    if (RAW.has(name) || name === "title") { // contents are not page text; title is read as plain text up to its end tag
      const e = lower.indexOf("</" + name, pos);
      if (name === "title") {
        if (!titleDone) { const stop = e < 0 ? n : e; mode = "title"; buf = html.slice(pos, Math.min(stop, pos + TEXT_CAP)); flush(); }
      }
      if (e < 0) break;
      const gt = html.indexOf(">", e);
      if (gt < 0) break;
      pos = gt + 1;
      continue;
    }
    if (name === "meta") {
      const key = (attrs["name"] ?? attrs["property"] ?? "").toLowerCase(), prop = (attrs["property"] ?? "").toLowerCase(), content = attrs["content"];
      if (content !== undefined) {
        if (key === "description" && !description) description = clean(content);
        if ((prop === "og:title" || key === "og:title") && !ogTitle) ogTitle = clean(content);
        if ((prop === "og:description" || key === "og:description") && !ogDescription) ogDescription = clean(content);
      }
    } else if (name === "h1" && !h1Done && !mode) { mode = "h1"; buf = ""; }
    else if (name === "a" && !mode) { mode = "a"; buf = ""; }
  }
  if (mode) flush();
  return { title, description, ogTitle, ogDescription, h1, linkTexts: links };
}

// ---------- talk links (oEmbed on a fixed list of video hosts) ----------

// Whole host names only. A suffix test would accept "evilyoutube.com" or "youtube.com.evil.example".
const OEMBED: Record<string, string> = {
  "youtube.com": "https://www.youtube.com/oembed", "www.youtube.com": "https://www.youtube.com/oembed",
  "m.youtube.com": "https://www.youtube.com/oembed", "youtu.be": "https://www.youtube.com/oembed",
  "vimeo.com": "https://vimeo.com/api/oembed.json", "www.vimeo.com": "https://vimeo.com/api/oembed.json",
  "player.vimeo.com": "https://vimeo.com/api/oembed.json",
  "ted.com": "https://www.ted.com/services/v1/oembed.json", "www.ted.com": "https://www.ted.com/services/v1/oembed.json",
};
const hasOwn = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);

// ---------- factory ----------

export function createSafeFetch(deps: Deps) {
  const guardedGet = createCore(deps);
  async function safeFetchPage(url: string, requests: RequestBudget = newRequestBudget(), site?: string): Promise<PageResult> {
    try {
      if (typeof url !== "string") return fail("bad_url");
      const r = await guardedGet(url, "text/html", "html", requests, site);
      if (!r.ok) return r;
      return { ok: true, finalUrl: r.finalUrl, status: r.status, ...extractPage(r.body) };
    } catch { return fail("network"); }
  }
  /** The website first, then more pages of it: all of them, and where they redirect to, must be on the first one's site. */
  async function safeFetchPages(urls: string[], requests: RequestBudget = newRequestBudget()): Promise<PageResult[]> {
    const seen = new Set<string>(), unique: string[] = [];
    for (const raw of urls) {
      const key = typeof raw === "string" ? raw.trim() : "";
      let norm = key;
      try { norm = new URL(key).toString(); } catch { /* keep as typed; the page check will refuse it */ }
      if (seen.has(norm)) continue;
      seen.add(norm); unique.push(key);
    }
    const out: PageResult[] = new Array(unique.length);
    const todo = unique.slice(0, MAX_PAGES_PER_CHECK);
    for (let i = MAX_PAGES_PER_CHECK; i < unique.length; i++) out[i] = fail("too_many_pages");
    const first = todo.length ? checkUrl(todo[0]) : null;
    const site = first instanceof URL ? first.hostname : undefined;
    let next = 0;
    const worker = async () => { while (next < todo.length) { const i = next++; out[i] = await safeFetchPage(todo[i], requests, site); } };
    await Promise.all(Array.from({ length: Math.min(PARALLEL, todo.length) }, worker));
    return out;
  }
  async function fetchTalkLink(url: string, requests: RequestBudget = newRequestBudget()): Promise<TalkResult> {
    try {
      let u: URL;
      try { u = new URL(String(url).trim()); } catch { return fail("bad_url"); }
      if (u.protocol !== "https:" && u.protocol !== "http:") return fail("bad_url");
      const host = (u.hostname.endsWith(".") ? u.hostname.slice(0, -1) : u.hostname).toLowerCase();
      if (!hasOwn(OEMBED, host)) return fail("unknown_host");
      const endpoint = `${OEMBED[host]}${OEMBED[host].includes("?") ? "&" : "?"}url=${encodeURIComponent(u.toString())}&format=json`;
      const r = await guardedGet(endpoint, "application/json", "json", requests);
      if (!r.ok) return r;
      let data: unknown;
      try { data = JSON.parse(r.body); } catch { return fail("not_json"); }
      if (typeof data !== "object" || data === null) return fail("not_json");
      const d = data as Record<string, unknown>;
      const title = typeof d.title === "string" ? clean(d.title) : "";
      const author = typeof d.author_name === "string" ? clean(d.author_name) : "";
      return { ok: true, host, title, author };
    } catch { return fail("network"); }
  }
  return { safeFetchPage, safeFetchPages, fetchTalkLink };
}

// The app uses this one. It takes no options but the shared count, so the checks cannot be switched off from outside.
const real = createSafeFetch(realDeps);
export const safeFetchPage = (url: string): Promise<PageResult> => real.safeFetchPage(url);
export const safeFetchPages = (urls: string[], requests?: RequestBudget): Promise<PageResult[]> => real.safeFetchPages(urls, requests);
export const fetchTalkLink = (url: string, requests?: RequestBudget): Promise<TalkResult> => real.fetchTalkLink(url, requests);
