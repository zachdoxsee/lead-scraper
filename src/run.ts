/**
 * One run, start to finish: search file → areas → businesses → duplicates
 * out → filters on what the listing says → each business's own website →
 * emails checked for a mail server → filters on what the site says →
 * the optional AI question → results/<name>-<date>.csv.
 *
 * Everything that touches the network is injectable (fetch, DNS, the AI
 * client), so the tests run the whole pipeline offline.
 */
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { askAi, makeClient, type AiClient } from "./ai.ts";
import type { Area, Business } from "./business.ts";
import type { Search } from "./config.ts";
import { crawl, isOwnSite, systemLookup, type RobotsCache } from "./crawl.ts";
import { chooseEmail, toCsv } from "./csv.ts";
import { passesSite, passesSource, type Verdict } from "./filters.ts";
import { geocode } from "./geocode.ts";
import { searchGoogle } from "./google.ts";
import { UserError, type Fetch } from "./http.ts";
import type { Lead } from "./lead.ts";
import { lookupMx, type MailHost } from "./mx.ts";
import { searchOsm } from "./osm.ts";
import { normalizePhones } from "./phones.ts";
import { consoleReporter, counter, type Reporter } from "./progress.ts";
import { pickEmail } from "./site.ts";
import { usedThisMonth } from "./usage.ts";

export type Env = Record<string, string | undefined>;

export type RunOptions = {
  /** Overrides the search file's "source". */
  source?: "osm" | "google";
  /** Look up the areas and print the plan, without searching for businesses. */
  dryRun?: boolean;
  /** Ctrl-C: stop and write what is done. */
  signal?: AbortSignal;
  reporter?: Reporter;
  fetch?: Fetch;
  now?: () => Date;
  outDir?: string;
  cacheDir?: string;
  usagePath?: string;
  resolveMx?: (domain: string) => Promise<{ exchange: string; priority: number }[]>;
  ai?: AiClient;
  sleep?: (ms: number) => Promise<void>;
  crawlTimeoutMs?: number;
  /** DNS for the private-address check; see CrawlOptions.lookup. */
  lookup?: (host: string) => Promise<string[]>;
  /** Websites read at once. */
  concurrency?: number;
};

export type RunSummary = {
  source: "osm" | "google";
  areas: Area[];
  file: string | null;
  found: number;
  checked: number;
  kept: number;
  withEmail: number;
  withPhone: number;
  /** Why businesses were left out, with counts. */
  dropped: Record<string, number>;
  googleRequests: number;
  interrupted: boolean;
};

const ABORTED = Symbol("aborted");

/** Resolves with ABORTED as soon as the signal fires, so Ctrl-C never waits on a slow server. */
function orAbort<T>(p: Promise<T>, signal?: AbortSignal): Promise<T | typeof ABORTED> {
  if (!signal) return p;
  if (signal.aborted) return Promise.resolve(ABORTED);
  return Promise.race([p, new Promise<typeof ABORTED>((resolve) => signal.addEventListener("abort", () => resolve(ABORTED), { once: true }))]);
}

/** Runs `fn` over `items`, `n` at a time, starting no new item once the signal fires. */
async function pool<T>(items: T[], n: number, fn: (item: T, i: number) => Promise<void>, signal?: AbortSignal): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < items.length && !signal?.aborted) {
      const i = next++;
      await fn(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, worker));
}

export function chooseSource(search: Search, env: Env, override?: "osm" | "google"): "osm" | "google" {
  const want = override ?? search.source;
  const hasKey = !!env.GOOGLE_MAPS_API_KEY?.trim();
  if (want === "google" && !hasKey) {
    throw new UserError(
      `This search is set to use Google Maps, but GOOGLE_MAPS_API_KEY isn't set. Add the key to .env (the README's "Google Maps" section shows how), or use the free OpenStreetMap search with "source": "osm".`,
    );
  }
  const source = want === "auto" ? (hasKey ? "google" : "osm") : want;
  if (source === "osm" && !search.osm.tags.length && !search.osm.nameMatches) {
    throw new UserError(
      want === "auto"
        ? `There's no Google key set up, so this search uses OpenStreetMap, but the search file has no "osm.tags" to look for. Add the OpenStreetMap tags for this kind of business (CLAUDE.md lists common ones), or add a Google key.`
        : `The search file has no "osm.tags" to look for on OpenStreetMap. Add the tags for this kind of business, like ["craft=roofer"].`,
    );
  }
  return source;
}

function monthlyCap(env: Env): number {
  const raw = env.GOOGLE_MONTHLY_CAP?.trim();
  if (!raw) return 900;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0) throw new UserError(`GOOGLE_MONTHLY_CAP in .env must be a whole number, like 900.`);
  return n;
}

const hostOf = (url: string | null): string | null => {
  if (!url) return null;
  try {
    return new URL(/^https?:\/\//i.test(url.trim()) ? url.trim() : `https://${url.trim()}`).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return null;
  }
};

const stamp = (d: Date) => {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
};

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

function describeFilters(s: Search): string[] {
  const f = s.filters;
  const out: string[] = [];
  if (f.minRating !== null) out.push(`rating ${f.minRating}+`);
  if (f.maxRating !== null) out.push(`rating up to ${f.maxRating}`);
  if (f.minReviews !== null) out.push(`${f.minReviews}+ reviews`);
  if (f.maxReviews !== null) out.push(`up to ${f.maxReviews} reviews`);
  if (f.storefront !== "any") out.push(f.storefront === "only" ? "has a storefront" : "service-area only");
  if (f.website !== "any") out.push(f.website === "required" ? "has a website" : "no website");
  if (f.email === "required") out.push("has an email");
  if (f.phone === "required") out.push("has a phone");
  if (f.onlineBooking !== "any") out.push(f.onlineBooking === "present" ? "books online" : "doesn't book online yet");
  if (f.builder.length) out.push(`site built on ${f.builder.join(" or ")}`);
  for (const m of f.siteMentions) out.push(`site mentions "${m}"`);
  for (const m of f.siteNotMentions) out.push(`site doesn't mention "${m}"`);
  if (!f.operationalOnly) out.push("including closed businesses");
  return out;
}

/**
 * DNS for the private-address check: the system's, unless a test passes a
 * stand-in fetch (then only a lookup it passes too). The CLI passes neither.
 */
export const siteLookup = (opts: Pick<RunOptions, "fetch" | "lookup">) => (opts.lookup !== undefined ? opts.lookup : opts.fetch ? undefined : systemLookup);

export async function run(search: Search, env: Env, opts: RunOptions = {}): Promise<RunSummary> {
  const r = opts.reporter ?? consoleReporter();
  const leads: (Lead | undefined)[] = [];
  const now = opts.now ?? (() => new Date());
  const fetchImpl = opts.fetch ?? fetch;
  const cacheDir = opts.cacheDir ?? ".cache";
  const usagePath = opts.usagePath ?? ".google-usage.json";
  const signal = opts.signal;
  const source = chooseSource(search, env, opts.source);
  const cap = source === "google" ? monthlyCap(env) : 0;
  const dropped: Record<string, number> = {};
  const drop = (v: Verdict) => {
    if (!v.ok) dropped[v.why] = (dropped[v.why] ?? 0) + 1;
    return v.ok;
  };
  const summary: RunSummary = { source, areas: [], file: null, found: 0, checked: 0, kept: 0, withEmail: 0, withPhone: 0, dropped, googleRequests: 0, interrupted: false };

  r.line(
    `Looking for ${search.what ? `"${search.what}"` : "businesses"} in ${plural(search.where.length, "place")}, using ${source === "google" ? "Google Maps" : "OpenStreetMap (free, no key)"}.`,
  );
  const filters = describeFilters(search);
  if (filters.length) r.line(`Keeping only: ${filters.join(", ")}.`);
  if (search.ai) r.line(`Then asking Claude about each one: "${search.ai.question}"`);
  const f = search.filters;
  if (source === "osm" && (f.minRating !== null || f.maxRating !== null || f.minReviews !== null || f.maxReviews !== null || f.storefront !== "any")) {
    r.line(`Note: ratings, reviews and storefront come from Google Maps, so those filters are skipped on OpenStreetMap.`);
  }

  // ── 1. Places ────────────────────────────────────────────────────────
  // All looked up first, so a place that needs fixing stops the run before anything is spent.
  for (const where of search.where) {
    const area = await orAbort(geocode(where, { fetch: fetchImpl, cachePath: join(cacheDir, "geocode.json"), sleep: opts.sleep }), signal);
    if (area === ABORTED) break;
    summary.areas.push(area);
    r.line(`📍 ${where}  →  ${area.label}`);
  }
  if (signal?.aborted) {
    summary.interrupted = true;
    r.line(`Stopped before any website was read, so there's nothing to save yet.`);
    return summary;
  }
  if (opts.dryRun) {
    r.line(`Dry run: the places above are what will be searched. Nothing else was fetched.`);
    if (source === "google") {
      r.line(`Google: at most ${search.limits.maxGoogleRequests} requests this run; ${usedThisMonth(usagePath, now())} of the ${cap} monthly safety limit used so far.`);
    }
    return summary;
  }

  // ── 2. Businesses: filtered on what the listing says, without repeats ──
  const found: { b: Business; country: string | null }[] = [];
  const seenIds = new Set<string>();
  const seenHosts = new Set<string>();
  const add = (b: Business, country: string | null) => {
    const id = `${b.source}:${b.sourceId}`;
    if (seenIds.has(id)) return;
    seenIds.add(id);
    summary.found++;
    // Filters before repeats: a closed or low-rated listing mustn't push out an open one sharing its website.
    if (!drop(passesSource(b, search.filters))) return;
    // The same business listed twice (two areas, or a chain's locations sharing one site): keep one.
    const host = b.website && isOwnSite(/^https?:/i.test(b.website) ? b.website : `https://${b.website}`) ? hostOf(b.website) : null;
    if (host && seenHosts.has(host)) return void drop({ ok: false, why: "same website as another listing" });
    if (host) seenHosts.add(host);
    found.push({ b, country });
  };

  let stopSearching = false;
  for (const area of summary.areas) {
    if (signal?.aborted || stopSearching) break;
    const at = `   ${area.query}:`;
    try {
      if (source === "osm") {
        r.status(`${at} searching OpenStreetMap${search.osm.nameMatches ? " (name patterns can take a minute or two)" : ""}…`);
        const got = await orAbort(searchOsm(area, search.osm, { fetch: fetchImpl, sleep: opts.sleep, onRetry: (sec) => r.status(`${at} the OpenStreetMap servers are busy: trying again in ${sec} seconds…`) }), signal);
        if (got === ABORTED) break;
        for (const b of got) add(b, area.country);
        r.status(`${at} ${plural(got.length, "business", "businesses")} on OpenStreetMap`, true);
        continue;
      }

      const left = search.limits.maxGoogleRequests - summary.googleRequests;
      if (left <= 0) {
        r.line(`${at} skipped, this run's ${search.limits.maxGoogleRequests} Google requests are used up ("limits.maxGoogleRequests").`);
        continue;
      }
      const enough = search.limits.maxBusinesses - found.length;
      if (enough <= 0) {
        r.line(`${at} skipped, already found ${search.limits.maxBusinesses} businesses ("limits.maxBusinesses").`);
        continue;
      }
      const got = await orAbort(
        searchGoogle(area, search.what, {
          key: env.GOOGLE_MAPS_API_KEY!.trim(),
          perRunCap: left,
          monthlyCap: cap,
          usagePath,
          storefront: search.filters.storefront,
          enough,
          counts: (b) => !seenIds.has(`google:${b.sourceId}`) && passesSource(b, search.filters).ok,
          fetch: fetchImpl,
          now,
          onProgress: (p) => r.status(`${at} ${plural(p.requests, "Google request")} · ${plural(p.found, "business", "businesses")} found`),
        }),
        signal,
      );
      if (got === ABORTED) break;
      summary.googleRequests += got.requests;
      for (const b of got.businesses) add(b, area.country);
      r.status(`${at} ${plural(got.businesses.length, "business", "businesses")} on Google Maps (${plural(got.requests, "request")})`, true);
      const pct = Math.round(got.coveredShare * 100);
      if (got.stoppedBy === "run cap") {
        r.line(`   Stopped at this run's limit of ${search.limits.maxGoogleRequests} Google requests, with about ${pct}% of the area searched. Raise "limits.maxGoogleRequests" to search the rest.`);
      } else if (got.stoppedBy === "monthly cap") {
        r.line(`   Stopped at the monthly safety limit of ${cap} Google requests, with about ${pct}% of the area searched. It resets next month, or change GOOGLE_MONTHLY_CAP in .env.`);
        stopSearching = true;
      } else if (got.stoppedBy === "error") {
        r.line(`   Google stopped answering partway (about ${pct}% of the area searched): ${got.problem}`);
        stopSearching = true;
      }
    } catch (err) {
      // Nothing found yet: it's a setup problem, say so. Otherwise keep what the earlier places found.
      if (!(err instanceof UserError) || !summary.found) throw err;
      r.line(`${at} skipped. ${err.message}`);
      if (source === "google") stopSearching = true;
    }
  }
  if (signal?.aborted) {
    summary.interrupted = true;
    r.line(`Stopped before any website was read, so there's nothing to save yet.`);
    return summary;
  }

  let toCheck = found;
  if (toCheck.length > search.limits.maxBusinesses) {
    r.line(`Checking the first ${search.limits.maxBusinesses} of ${toCheck.length} ("limits.maxBusinesses" in the search file).`);
    toCheck = toCheck.slice(0, search.limits.maxBusinesses);
  }
  summary.checked = toCheck.length;
  if (!toCheck.length) {
    r.line(`No businesses to check. ${summary.found ? "The filters left none." : "Nothing was found in these places: try a wider area or other tags."}`);
    return finish();
  }

  // ── 3. Each business's own website ─────────────────────────────────────
  const robots: RobotsCache = new Map();
  const mx = new Map<string, Promise<MailHost>>();
  const mailHostOf = (email: string) => {
    const domain = email.split("@")[1] ?? "";
    if (!mx.has(domain)) mx.set(domain, lookupMx(email, { resolve: opts.resolveMx }));
    return mx.get(domain)!;
  };
  const readWebsites = search.filters.website !== "none";
  let emails = 0;
  const progress = counter(r, toCheck.length, (n) => `   ${n}/${toCheck.length} checked · ${plural(emails, "email")} found`);
  r.line(readWebsites ? `🌐 Reading ${plural(toCheck.length, "website")} (${opts.concurrency ?? 6} at a time, robots.txt respected)` : `Checking ${plural(toCheck.length, "business", "businesses")}`);

  const checkOne = async (b: Business, country: string | null): Promise<Lead> => {
    let site: Lead["site"] = null;
    let siteNote: string | null = null;
    let sources: Record<string, string> = {};
    if (!b.website) siteNote = "no website listed";
    else if (readWebsites) {
      const c = await crawl(b.website, { fetch: fetchImpl, robots, country, timeoutMs: opts.crawlTimeoutMs, lookup: siteLookup(opts) ?? null });
      if (c.ok) ({ site, sources } = c);
      else siteNote = c.error;
    }
    const siteUrl = site?.url ?? b.website;
    const { email: first, others } = chooseEmail(site?.emails ?? [], b.osm?.email ?? null, siteUrl);
    const candidates = first ? [first, ...others] : [];
    const hosts = await Promise.all(candidates.map(mailHostOf));
    const deliverable = candidates.filter((_, k) => hosts[k] !== "none");
    const email = pickEmail(deliverable, siteUrl);
    const phones = [...new Set([...(site?.phones ?? []), ...normalizePhones(b.osm?.phone, country)])];
    return {
      business: b,
      site,
      siteNote,
      email,
      otherEmails: deliverable.filter((e) => e !== email),
      emailFoundOn: email ? (sources[email] ?? (site?.emails.includes(email) ? site.url : "OpenStreetMap")) : null,
      mailHost: email ? hosts[candidates.indexOf(email)] : null,
      phone: phones[0] ?? null,
      otherPhones: phones.slice(1),
      ai: null,
    };
  };

  const work = pool(
    toCheck,
    opts.concurrency ?? 6,
    async ({ b, country }, i) => {
      let lead: Lead;
      try {
        lead = await checkOne(b, country);
      } catch {
        // One strange business must never end the run.
        lead = { business: b, site: null, siteNote: "couldn't be checked", email: null, otherEmails: [], emailFoundOn: null, mailHost: null, phone: null, otherPhones: [], ai: null };
      }
      leads[i] = lead;
      if (lead.email) emails++;
      progress.tick();
    },
    signal,
  );
  if ((await orAbort(work, signal)) === ABORTED) {
    summary.interrupted = true;
    r.line(`Stopped: saving the ${plural(leads.filter(Boolean).length, "business", "businesses")} checked so far.`);
  } else progress.finish();

  // ── 4. Filters on the website ───────────────────────────────────────────
  let kept = leads.filter((l): l is Lead => !!l && drop(passesSite(l, search.filters)));

  // ── 5. The AI question ──────────────────────────────────────────────────
  if (search.ai && kept.length && summary.interrupted) {
    r.line(`The AI question was skipped because the run was stopped early: the spreadsheet has every business that passed the other filters.`);
  } else if (search.ai && kept.length) {
    const { question, keep } = search.ai;
    const ask = kept.slice(0, search.limits.maxAiChecks);
    const unchecked = kept.length - ask.length;
    r.line(`🤖 Asking Claude about ${plural(ask.length, "business", "businesses")}${unchecked ? ` (the first ${search.limits.maxAiChecks}: "limits.maxAiChecks")` : ""}`);
    let skipped: string | null = null;
    let failed = 0;
    let firstFailure = "";
    const withText = ask.filter((l) => l.site).length;
    const client = opts.ai ?? makeClient();
    const aiProgress = counter(r, ask.length, (n) => `   ${n}/${ask.length} answered`);
    try {
      const asking = pool(
        ask,
        4,
        async (l) => {
          if (!l.site) l.ai = { answer: "unsure", reason: "No website text to read." };
          else {
            try {
              l.ai = await askAi(question, { name: l.business.osm?.name ?? l.site.name, website: l.site.url, text: l.site.text }, client);
            } catch (err) {
              if (err instanceof UserError) throw err;
              failed++;
              firstFailure ||= ((err as Error)?.message ?? String(err)).replace(/\s+/g, " ").slice(0, 200);
              l.ai = { answer: "unsure", reason: "The AI check failed for this business." };
            }
          }
          aiProgress.tick();
        },
        signal,
      );
      if ((await orAbort(asking, signal)) === ABORTED) {
        summary.interrupted = true;
        r.line(`Stopped: saving what's done so far.`);
      } else aiProgress.finish();
    } catch (err) {
      if (!(err instanceof UserError)) throw err;
      skipped = err.message;
    }
    if (!skipped && withText && failed === withText) skipped = `every AI request failed (${firstFailure}).`;
    if (skipped) {
      for (const l of kept) l.ai = null;
      r.line(`The AI check was skipped: ${skipped}`);
      r.line(`The spreadsheet has every business that passed the other filters.`);
    } else {
      if (failed) r.line(`   The AI check failed for ${plural(failed, "business", "businesses")} (${firstFailure}); they're marked unsure.`);
      if (keep !== "any") {
        kept = kept.filter((l) => {
          if (!l.ai) return drop({ ok: false, why: summary.interrupted ? "not asked (stopped early)" : `not asked ("limits.maxAiChecks")` });
          return drop(l.ai.answer === keep ? { ok: true } : { ok: false, why: `AI answered ${l.ai.answer}` });
        });
      }
    }
  }

  summary.kept = kept.length;
  summary.withEmail = kept.filter((l) => l.email).length;
  summary.withPhone = kept.filter((l) => l.phone).length;

  // ── 6. The spreadsheet ──────────────────────────────────────────────────
  if (kept.length) {
    const outDir = opts.outDir ?? "results";
    mkdirSync(outDir, { recursive: true });
    let file = join(outDir, `${search.name}-${stamp(now())}.csv`);
    for (let n = 2; existsSync(file); n++) file = join(outDir, `${search.name}-${stamp(now())}-${n}.csv`);
    writeFileSync(file, toCsv(kept));
    summary.file = file;
  }
  return finish();

  function finish(): RunSummary {
    r.line("");
    if (summary.file) {
      r.line(`✅ ${plural(summary.kept, "business", "businesses")} saved to ${summary.file}`);
      r.line(`   ${summary.withEmail} with an email, ${summary.withPhone} with a phone number`);
    } else if (summary.checked) {
      r.line(`No businesses passed every filter, so no file was written.`);
    }
    const reasons = Object.entries(dropped).sort((a, b) => b[1] - a[1]);
    if (reasons.length) r.line(`   Left out: ${reasons.map(([why, n]) => `${n} ${why}`).join(", ")}`);
    if (source === "google") {
      r.line(`   Google requests: ${summary.googleRequests} this run, ${usedThisMonth(usagePath, now())} of the ${cap} monthly safety limit used.`);
    }
    if (summary.file) r.line(`   ${source === "osm" ? "Business listings" : "Place lookup"} © OpenStreetMap contributors (ODbL).`);
    return summary;
  }
}
