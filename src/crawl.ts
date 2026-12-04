/**
 * Read a business's own website: the home page, then up to two same-site
 * pages that look like contact, about or booking. Never throws: a business
 * with a broken site is still a lead, so a failure comes back as a reason.
 *
 * This fetches URLs from the internet in bulk, so it is careful:
 *   - robots.txt is honoured for every request (RFC 9309, token "lead-scraper");
 *   - http(s) only, no private, local or link-local hosts, and redirects are
 *     followed by hand so every hop is checked;
 *   - a timeout and a size cap per page, one request at a time per site.
 */
import { UA, type Fetch } from "./http.ts";
import { ALLOW_ALL, DISALLOW_ALL, parseRobots, robotsAllows, type RobotsRules } from "./robots.ts";
import { mergeFindings, readSite, type SiteFindings } from "./site.ts";

const TIMEOUT_MS = 8_000;
const MAX_BYTES = 768 * 1024;
const MAX_HOPS = 4;
const ROBOTS_MAX_BYTES = 256 * 1024;

/** Hosts never fetched: local names and private, loopback, link-local and carrier-grade NAT addresses. */
export function blocked(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local") || h.endsWith(".internal") || h.endsWith(".lan") || h.endsWith(".home.arpa")) return true;
  if (h === "::" || h === "::1" || /^f[cd][0-9a-f]{0,2}:/.test(h) || /^fe[89ab][0-9a-f]?:/.test(h) || h.startsWith("::ffff:")) return true;
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (!v4) return false;
  const [a, b] = [Number(v4[1]), Number(v4[2])];
  if (a === 10 || a === 127 || a === 0 || a >= 224) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 169 && b === 254) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

/** Profile pages on big platforms are not the business's own site. */
const NOT_OWN_SITE =
  /(^|\.)(facebook\.com|fb\.com|instagram\.com|yelp\.[a-z.]+|google\.[a-z.]+|goo\.gl|g\.page|linktr\.ee|linkin\.bio|business\.site|tiktok\.com|youtube\.com|x\.com|twitter\.com|nextdoor\.com|angi\.com|thumbtack\.com|bbb\.org|tripadvisor\.[a-z.]+|linkedin\.com|wa\.me|whatsapp\.com)$/i;

export function isOwnSite(url: string): boolean {
  try {
    return !NOT_OWN_SITE.test(new URL(url).hostname.replace(/^www\./, ""));
  } catch {
    return false;
  }
}

/**
 * The body, up to `max` bytes. Races every read against the abort signal, so
 * a server that sends headers and then stalls can't hold a slot forever.
 */
async function readCapped(res: Response, max: number, signal: AbortSignal): Promise<string> {
  const reader = res.body?.getReader();
  if (!reader) return (await res.text()).slice(0, max);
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
  return new TextDecoder("utf-8", { fatal: false }).decode(out);
}

/** robots.txt per origin, fetched once per run. */
export type RobotsCache = Map<string, Promise<RobotsRules>>;

type Get = { url: string; status: number; type: string; body: string } | { error: string };

/** One GET with every redirect hop checked (and, when `robots` is given, allowed by robots.txt). */
async function get(start: string, o: { fetch: Fetch; accept: string; max: number; hops: number; timeoutMs?: number; robots?: (u: URL) => Promise<boolean> }): Promise<Get> {
  let url = start;
  for (let hop = 0; hop <= o.hops; hop++) {
    let u: URL;
    try {
      u = new URL(url);
    } catch {
      return { error: "bad url" };
    }
    if (u.protocol !== "https:" && u.protocol !== "http:") return { error: "not a web address" };
    if (blocked(u.hostname)) return { error: "blocked host" };
    if (o.robots && !(await o.robots(u))) return { error: "robots.txt disallows" };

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
        url = new URL(next, u).toString();
        continue;
      }
      // The timer can fire while the body is still arriving: that abort throws here, not at fetch.
      try {
        if (!res.ok) void res.body?.cancel().catch(() => {});
        const body = res.ok ? await readCapped(res, o.max, ctrl.signal) : "";
        return { url: u.toString(), status: res.status, type: res.headers.get("content-type") ?? "", body };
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
 * 5xx or unreachable: RFC 9309 says assume everything is disallowed.
 */
async function fetchRobots(origin: string, fetchImpl: Fetch, timeoutMs?: number): Promise<RobotsRules> {
  const r = await get(`${origin}/robots.txt`, { fetch: fetchImpl, accept: "text/plain,*/*", max: ROBOTS_MAX_BYTES, hops: 5, timeoutMs });
  if ("error" in r) return DISALLOW_ALL;
  if (r.status >= 200 && r.status < 300) return /html/i.test(r.type) && /<html\b/i.test(r.body) ? ALLOW_ALL : parseRobots(r.body);
  if (r.status >= 400 && r.status < 500) return ALLOW_ALL;
  return DISALLOW_ALL;
}

export type CrawlOptions = { fetch?: Fetch; robots?: RobotsCache; timeoutMs?: number };

export async function getHtml(start: string, opts: CrawlOptions = {}): Promise<{ url: string; html: string } | { error: string }> {
  const fetchImpl = opts.fetch ?? fetch;
  const cache = opts.robots ?? new Map();
  const allowed = async (u: URL) => {
    if (!cache.has(u.origin)) cache.set(u.origin, fetchRobots(u.origin, fetchImpl, opts.timeoutMs));
    return robotsAllows(await cache.get(u.origin)!, u.pathname + u.search);
  };
  const r = await get(start, { fetch: fetchImpl, accept: "text/html,application/xhtml+xml", max: MAX_BYTES, hops: MAX_HOPS, timeoutMs: opts.timeoutMs, robots: allowed });
  if ("error" in r) return r;
  if (r.status < 200 || r.status >= 300) return { error: `http ${r.status}` };
  if (r.type && !/html/i.test(r.type)) return { error: "not a web page" };
  return { url: r.url, html: r.body };
}

/** `sources` maps each email and phone to the page it was read on. */
export type Crawl = { ok: true; site: SiteFindings; pages: string[]; sources: Record<string, string> } | { ok: false; error: string };

export async function crawl(website: string, opts: CrawlOptions & { country: string | null }): Promise<Crawl> {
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
}
