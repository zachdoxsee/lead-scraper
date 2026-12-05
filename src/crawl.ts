/**
 * Read a business's own website: the home page, then up to two same-site
 * pages that look like contact, about or booking. Never throws: a business
 * with a broken site is still a lead, so a failure comes back as a reason.
 *
 * This fetches URLs from the internet in bulk, so it is careful:
 *   - robots.txt is honoured for every request (RFC 9309, token "lead-scraper");
 *   - http(s) only, and never a private, local or link-local address: the
 *     name is checked, then what it resolves to, at every redirect hop;
 *   - a timeout and a size cap per page, one request at a time per site.
 */
import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";
import { UA, type Fetch } from "./http.ts";
import { ALLOW_ALL, DISALLOW_ALL, parseRobots, robotsAllows, type RobotsRules } from "./robots.ts";
import { mergeFindings, readSite, type SiteFindings } from "./site.ts";

const TIMEOUT_MS = 8_000;
const MAX_BYTES = 768 * 1024;
const MAX_HOPS = 4;
/** RFC 9309 asks crawlers to read at least 500 KiB of robots.txt. */
const ROBOTS_MAX_BYTES = 512 * 1024;
const DNS_TIMEOUT_MS = 5_000;

function v4Blocked(a: number, b: number): boolean {
  if (a === 10 || a === 127 || a === 0 || a >= 224) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 169 && b === 254) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a === 192 && b === 0) return true;
  return false;
}

/** Hosts never fetched: local names and private, loopback, link-local, carrier-grade NAT and other special addresses. */
export function blocked(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
  if (!h) return true;
  if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal") || h.endsWith(".lan") || h.endsWith(".home.arpa")) return true;
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (v4) return v4Blocked(Number(v4[1]), Number(v4[2]));
  if (!h.includes(":")) return false;
  // IPv6. Anything starting "::" is unspecified, loopback or an IPv4-compatible/mapped address.
  if (h.startsWith("::")) return true;
  if (/^f[cd][0-9a-f]{0,2}:/.test(h)) return true; // unique local fc00::/7
  if (/^fe[89a-f][0-9a-f]?:/.test(h)) return true; // link-local fe80::/10 and old site-local fec0::/10
  if (/^ff/.test(h)) return true; // multicast
  if (/^64:ff9b:/.test(h)) return true; // NAT64: an IPv4 address inside
  if (/^2001:0?db8:/.test(h)) return true; // documentation
  return false;
}

type Lookup = (host: string) => Promise<string[]>;

export async function systemLookup(host: string): Promise<string[]> {
  let timer: NodeJS.Timeout | undefined;
  try {
    const found = await Promise.race([
      dnsLookup(host, { all: true, verbatim: true }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("dns timeout")), DNS_TIMEOUT_MS);
      }),
    ]);
    return found.map((a) => a.address);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Sites that are a profile, listing or booking page on someone else's
 * platform, not the business's own site. They aren't read, and two
 * businesses on one of them aren't taken for the same business.
 */
const NOT_OWN_SITE =
  /(^|\.)(facebook\.com|fb\.com|instagram\.com|yelp\.[a-z.]+|google\.[a-z.]+|goo\.gl|g\.page|linktr\.ee|linkin\.bio|business\.site|tiktok\.com|youtube\.com|x\.com|twitter\.com|nextdoor\.com|angi\.com|homeadvisor\.com|thumbtack\.com|houzz\.[a-z.]+|bbb\.org|tripadvisor\.[a-z.]+|linkedin\.com|wa\.me|whatsapp\.com|booksy\.com|vagaro\.com|fresha\.com|styleseat\.com|schedulicity\.com|calendly\.com|squareup\.com|acuityscheduling\.com|setmore\.com|mindbodyonline\.com|opentable\.[a-z.]+|resy\.com|exploretock\.com|toasttab\.com|doordash\.com|ubereats\.com|grubhub\.com|deliveroo\.[a-z.]+|just-eat\.[a-z.]+|zocdoc\.com|healthgrades\.com|booking\.com|airbnb\.[a-z.]+|expedia\.[a-z.]+|etsy\.com|treatwell\.[a-z.]+|checkatrade\.com|trustatrader\.com|yell\.com)$/i;

export function isOwnSite(url: string): boolean {
  try {
    return !NOT_OWN_SITE.test(new URL(url).hostname.replace(/\.+$/, "").replace(/^www\./, ""));
  } catch {
    return false;
  }
}

/**
 * The body's bytes, up to `max`. Races every read against the abort signal,
 * so a server that sends headers and then stalls can't hold a slot forever.
 */
async function readCapped(res: Response, max: number, signal: AbortSignal): Promise<Uint8Array> {
  const reader = res.body?.getReader();
  if (!reader) return new Uint8Array(0);
  const aborted = new Promise<never>((_, reject) => {
    const fail = () => reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
    if (signal.aborted) fail();
    else signal.addEventListener("abort", fail, { once: true });
  });
  aborted.catch(() => {});
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    let step: ReadableStreamReadResult<Uint8Array>;
    try {
      step = await Promise.race([reader.read(), aborted]);
    } catch (err) {
      void reader.cancel().catch(() => {});
      throw err;
    }
    const { done, value } = step;
    if (done || !value) break;
    chunks.push(value);
    size += value.length;
    if (size >= max) {
      void reader.cancel().catch(() => {});
      break;
    }
  }
  const out = new Uint8Array(Math.min(size, max));
  let at = 0;
  for (const c of chunks) {
    if (at >= out.length) break;
    const take = Math.min(c.length, out.length - at);
    out.set(c.subarray(0, take), at);
    at += take;
  }
  return out;
}

/** Text in the page's own encoding: the Content-Type charset, else a <meta charset> (UTF-16 there means UTF-8), else UTF-8. */
export function decodeBody(bytes: Uint8Array, contentType: string): string {
  const meta = /<meta[^>]{0,200}?charset\s*=\s*["']?([\w.:-]+)/i.exec(new TextDecoder("latin1").decode(bytes.subarray(0, 4096)))?.[1];
  // A page that declares UTF-16 in its own markup can't be UTF-16 (the markup was readable as ASCII): browsers read it as UTF-8.
  const label = /charset\s*=\s*["']?([\w.:-]+)/i.exec(contentType)?.[1] ?? (meta && !/^utf-?16/i.test(meta) ? meta : undefined) ?? "utf-8";
  try {
    return new TextDecoder(label, { fatal: false }).decode(bytes);
  } catch {
    return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  }
}

/** robots.txt per origin, fetched once per run: its rules, or why it couldn't be read. */
export type RobotsCache = Map<string, Promise<{ rules: RobotsRules; problem: string | null }>>;

type Get = { url: string; status: number; type: string; body: string } | { error: string };

type GetOptions = {
  fetch: Fetch;
  lookup: Lookup | null;
  accept: string;
  max: number;
  hops: number;
  timeoutMs?: number;
  /** null when allowed, else why not. */
  robots?: (u: URL) => Promise<string | null>;
};

/** One GET with every redirect hop checked: the address, what it resolves to, and robots.txt. */
async function get(start: string, o: GetOptions): Promise<Get> {
  let url = start;
  for (let hop = 0; hop <= o.hops; hop++) {
    let u: URL;
    try {
      u = new URL(url);
    } catch {
      return { error: "bad web address" };
    }
    if (u.protocol !== "https:" && u.protocol !== "http:") return { error: "not a web address" };
    if (blocked(u.hostname)) return { error: "blocked host" };
    const bare = u.hostname.replace(/^\[|\]$/g, "");
    if (o.lookup && !isIP(bare)) {
      let addresses: string[];
      try {
        addresses = await o.lookup(bare);
      } catch {
        return { error: "unreachable" };
      }
      if (!addresses.length) return { error: "unreachable" };
      if (addresses.some(blocked)) return { error: "blocked host" };
    }
    if (o.robots) {
      const why = await o.robots(u);
      if (why) return { error: why };
    }

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), o.timeoutMs ?? TIMEOUT_MS);
    try {
      let res: Response;
      try {
        res = await o.fetch(u.toString(), { redirect: "manual", signal: ctrl.signal, headers: { "user-agent": UA, accept: o.accept } });
      } catch (err) {
        return { error: (err as Error).name === "AbortError" ? "timed out" : "unreachable" };
      }
      if (res.status >= 300 && res.status < 400) {
        const next = res.headers.get("location");
        // Not awaited: a cancel can wait on the other side of a teed stream forever.
        void res.body?.cancel().catch(() => {});
        if (!next) return { error: `http ${res.status}` };
        try {
          url = new URL(next, u).toString();
        } catch {
          return { error: "bad redirect" };
        }
        continue;
      }
      // The timer can fire while the body is still arriving: that abort throws here, not at fetch.
      try {
        if (!res.ok) void res.body?.cancel().catch(() => {});
        const type = res.headers.get("content-type") ?? "";
        const body = res.ok ? decodeBody(await readCapped(res, o.max, ctrl.signal), type) : "";
        return { url: u.toString(), status: res.status, type, body };
      } catch (err) {
        return { error: (err as Error).name === "AbortError" ? "timed out" : "unreadable" };
      }
    } finally {
      clearTimeout(timer);
    }
  }
  return { error: "too many redirects" };
}

/**
 * The rules for one origin. 2xx: the file's rules. 4xx: no file, so allowed.
 * 5xx or unreachable: RFC 9309 says assume everything is disallowed, and the
 * reason says what actually happened (a site that is down isn't "blocking").
 */
async function fetchRobots(origin: string, o: Omit<GetOptions, "accept" | "max" | "hops" | "robots">): Promise<{ rules: RobotsRules; problem: string | null }> {
  const r = await get(`${origin}/robots.txt`, { ...o, accept: "text/plain,*/*", max: ROBOTS_MAX_BYTES, hops: 5 });
  if ("error" in r) return { rules: DISALLOW_ALL, problem: r.error === "too many redirects" || r.error === "blocked host" ? r.error : r.error === "timed out" ? "timed out" : "unreachable" };
  if (r.status >= 200 && r.status < 300) return { rules: /html/i.test(r.type) && /<html\b/i.test(r.body) ? ALLOW_ALL : parseRobots(r.body), problem: null };
  if (r.status >= 400 && r.status < 500) return { rules: ALLOW_ALL, problem: null };
  return { rules: DISALLOW_ALL, problem: `server error (http ${r.status})` };
}

export type CrawlOptions = {
  fetch?: Fetch;
  robots?: RobotsCache;
  timeoutMs?: number;
  /**
   * Resolves a host name to its addresses, which are checked against the
   * private ranges. Defaults to the system's DNS when `fetch` is the real one;
   * with a stand-in fetch (tests) it is skipped unless given.
   */
  lookup?: Lookup | null;
};

export async function getHtml(start: string, opts: CrawlOptions = {}): Promise<{ url: string; html: string } | { error: string }> {
  const fetchImpl = opts.fetch ?? fetch;
  const lookup = opts.lookup !== undefined ? opts.lookup : opts.fetch ? null : systemLookup;
  const cache: RobotsCache = opts.robots ?? new Map();
  const robots = async (u: URL): Promise<string | null> => {
    if (!cache.has(u.origin)) cache.set(u.origin, fetchRobots(u.origin, { fetch: fetchImpl, lookup, timeoutMs: opts.timeoutMs }));
    const v = await cache.get(u.origin)!;
    if (v.problem) return v.problem;
    return robotsAllows(v.rules, u.pathname + u.search) ? null : "robots.txt disallows";
  };
  const r = await get(start, { fetch: fetchImpl, lookup, accept: "text/html,application/xhtml+xml", max: MAX_BYTES, hops: MAX_HOPS, timeoutMs: opts.timeoutMs, robots });
  if ("error" in r) return r;
  if (r.status < 200 || r.status >= 300) return { error: `http ${r.status}` };
  if (r.type && !/html/i.test(r.type)) return { error: "not a web page" };
  return { url: r.url, html: r.body };
}

/** `sources` maps each email and phone to the page it was read on. */
export type Crawl = { ok: true; site: SiteFindings; pages: string[]; sources: Record<string, string> } | { ok: false; error: string };

export async function crawl(website: string, opts: CrawlOptions & { country: string | null }): Promise<Crawl> {
  try {
    const start = /^https?:\/\//i.test(website.trim()) ? website.trim() : `https://${website.trim()}`;
    if (!isOwnSite(start)) return { ok: false, error: "not the business's own site" };
    opts = { ...opts, robots: opts.robots ?? new Map() };
    const home = await getHtml(start, opts);
    if ("error" in home) return { ok: false, error: home.error };
    if (!isOwnSite(home.url)) return { ok: false, error: "redirects to a profile page, not its own site" };
    const first = readSite(home.html, home.url, opts.country);
    let site = first;
    const pages = [home.url];
    const sources: Record<string, string> = {};
    for (const v of [...first.emails, ...first.phones]) sources[v] = home.url;
    for (const page of first.nextPages) {
      if (pages.includes(page)) continue;
      const got = await getHtml(page, opts);
      if ("error" in got) continue;
      const b = readSite(got.html, got.url, opts.country);
      for (const v of [...b.emails, ...b.phones]) sources[v] ??= got.url;
      site = mergeFindings(site, b);
      pages.push(got.url);
    }
    return { ok: true, site, pages, sources };
  } catch {
    // Belt and braces: one strange site must never end the whole run.
    return { ok: false, error: "unreadable" };
  }
}
