import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "../src/cli.ts";
import { parseSearch } from "../src/config.ts";
import { ENDPOINT } from "../src/google.ts";
import { resetRateLimit } from "../src/geocode.ts";
import { UserError, type Fetch } from "../src/http.ts";
import { memoryReporter } from "../src/progress.ts";
import { run, siteLookup, type RunOptions } from "../src/run.ts";
import { systemLookup } from "../src/crawl.ts";
import { fakePlaces, type FakePlace } from "./fake-places.ts";
import { fakeFetch, html, json, text } from "./helpers.ts";

const NOMINATIM = "https://nominatim.openstreetmap.org/search*";
const OVERPASS = "https://overpass-api.de/api/interpreter";
const testville = [{ display_name: "Testville, Test County, Texas, United States", boundingbox: ["30.0", "30.4", "-98.0", "-97.6"], osm_type: "relation", osm_id: 42, importance: 0.7, address: { country_code: "us" } }];

const node = (id: number, tags: Record<string, string>) => ({ type: "node", id, lat: 30.2, lon: -97.8, tags });
const overpass = {
  elements: [
    node(1, { name: "Alpha Roofing", craft: "roofer", website: "https://alpha-roofing.example", "addr:street": "Main St", "addr:housenumber": "1", "addr:city": "Testville" }),
    node(2, { name: "Bravo Roofs", craft: "roofer", website: "bravo-roofs.example", phone: "+1 512-867-5309" }),
    node(3, { name: "Charlie Roof Co", craft: "roofer", email: "charlie@charlie-roof.example", phone: "(512) 867-5310" }),
    node(4, { name: "Alpha Roofing North", craft: "roofer", website: "https://www.alpha-roofing.example/north" }),
    node(5, { name: "Delta Roofing", craft: "roofer", website: "https://delta-roofing.example" }),
    node(6, { name: "Echo Roofing", craft: "roofer", website: "https://www.facebook.com/echoroofing" }),
  ],
};
const sites: Record<string, string> = {
  "https://alpha-roofing.example/": `<html><head><title>Alpha Roofing | Testville roofers</title><meta name="description" content="Roof repair and replacement."></head>
    <body><a href="mailto:info@alpha-roofing.example">Email us</a> <a href="tel:+15128675311">Call</a>
    <a href="https://calendly.com/alpha/estimate">Book an estimate</a> We install metal roofs.</body></html>`,
  "https://bravo-roofs.example/": `<html><head><title>Bravo Roofs</title></head><body>Contact: bravo@deadmail.example. Shingle roofs only.</body></html>`,
  "https://delta-roofing.example/": `<html><head><title>Delta Roofing</title></head><body>Email office@delta-roofing.example. A national franchise. Metal roofs too.</body></html>`,
};
function routes(extra: Record<string, Parameters<typeof fakeFetch>[0][string]> = {}) {
  const r: Parameters<typeof fakeFetch>[0] = { [NOMINATIM]: json(testville), [OVERPASS]: json(overpass), ...extra };
  for (const [url, body] of Object.entries(sites)) {
    r[url] ??= html(body);
    r[`${new URL(url).origin}/robots.txt`] ??= text("", 404);
  }
  return r;
}
const mx = async (domain: string) => {
  if (domain === "deadmail.example") throw Object.assign(new Error("nx"), { code: "ENOTFOUND" });
  return [{ exchange: "aspmx.l.google.com", priority: 1 }];
};

let dir = "";
const opts = (more: Omit<Partial<RunOptions>, "reporter"> = {}): RunOptions & { reporter: ReturnType<typeof memoryReporter> } => ({
  reporter: memoryReporter(),
  outDir: join(dir, "results"),
  cacheDir: join(dir, ".cache"),
  usagePath: join(dir, "usage.json"),
  resolveMx: mx,
  sleep: async () => {},
  now: () => new Date(2026, 11, 5, 14, 32),
  crawlTimeoutMs: 2000,
  ...more,
});
const roofers = (more: Record<string, unknown> = {}) =>
  parseSearch({ name: "roofers", what: "roofing contractor", where: ["Testville, TX"], osm: { tags: ["craft=roofer"] }, ...more });

function readCsv(file: string): Record<string, string>[] {
  const rows: string[][] = [];
  let row: string[] = [], field = "", quoted = false;
  const s = readFileSync(file, "utf8").replace(/^﻿/, "");
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quoted) {
      if (ch === '"' && s[i + 1] === '"') (field += '"'), i++;
      else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") row.push(field), (field = "");
    else if (ch === "\r" && s[i + 1] === "\n") row.push(field), rows.push(row), (row = []), (field = ""), i++;
    else field += ch;
  }
  const [head, ...body] = rows;
  return body.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i]])));
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "ls-run-"));
  resetRateLimit();
});

test("OpenStreetMap end to end: finds, dedupes, reads sites, checks mail servers, writes the CSV", async () => {
  const f = fakeFetch(routes());
  const o = opts({ fetch: f });
  const s = await run(roofers(), {}, o);
  assert.equal(s.source, "osm");
  assert.equal(s.found, 6);
  assert.equal(s.checked, 5, "Alpha Roofing North shares alpha-roofing.example, so it's one business");
  assert.equal(s.dropped["same website as another listing"], 1);
  assert.equal(s.file, join(dir, "results", "roofers-2026-12-05-1432.csv"));
  const rows = readCsv(s.file!);
  assert.deepEqual(rows.map((r) => r.name), ["Alpha Roofing", "Bravo Roofs", "Charlie Roof Co", "Delta Roofing", "Echo Roofing"]);
  const [alpha, bravo, charlie, delta, echo] = rows;
  assert.equal(alpha.email, "info@alpha-roofing.example");
  assert.equal(alpha.email_found_on, "https://alpha-roofing.example/");
  assert.equal(alpha.mail_host, "google");
  assert.equal(alpha.phone, "+15128675311");
  assert.equal(alpha.online_booking, "Calendly");
  assert.equal(alpha.address, "1 Main St, Testville");
  assert.equal(alpha.data_credit, "© OpenStreetMap contributors");
  assert.equal(bravo.email, "", "deadmail.example has no mail server, so its address is dropped");
  assert.equal(bravo.phone, "+15128675309", "OSM's phone, normalised");
  assert.equal(charlie.email, "charlie@charlie-roof.example");
  assert.equal(charlie.email_found_on, "OpenStreetMap");
  assert.equal(charlie.site_note, "no website listed");
  assert.equal(delta.email, "office@delta-roofing.example");
  assert.equal(echo.site_note, "not the business's own site");
  assert.equal(s.withEmail, 3);
  assert.ok(o.reporter.lines.some((l) => l.includes("Testville, Test County, Texas")), "prints what the place was taken to mean");
  assert.ok(o.reporter.lines.some((l) => l.includes("© OpenStreetMap contributors")));
  // Overpass searched inside the boundary, not just the box.
  const q = decodeURIComponent(String(f.calls.find((c) => c.url === OVERPASS)!.init!.body));
  assert.match(q, /area\(id:3600000042\)/);
});

test("site filters drop what doesn't fit and say why", async () => {
  const s = await run(roofers({ filters: { email: "required", siteMentions: ["metal roofs"], siteNotMentions: ["franchise"] } }), {}, opts({ fetch: fakeFetch(routes()) }));
  assert.deepEqual(readCsv(s.file!).map((r) => r.name), ["Alpha Roofing"]);
  assert.equal(s.dropped["no email found"], 2);
  assert.equal(s.dropped[`site mentions "franchise"`], 1);
  assert.equal(s.dropped["no website"], 1, "Charlie has an email on OpenStreetMap but no site to search");
});

test("maxBusinesses caps how many are checked", async () => {
  const s = await run(roofers({ limits: { maxBusinesses: 2 } }), {}, opts({ fetch: fakeFetch(routes()) }));
  assert.equal(s.checked, 2);
  assert.equal(readCsv(s.file!).length, 2);
});

test("nothing passes: no file, and the reasons", async () => {
  const o = opts({ fetch: fakeFetch(routes()) });
  const s = await run(roofers({ filters: { siteMentions: ["solar panels"] } }), {}, o);
  assert.equal(s.file, null);
  assert.ok(o.reporter.lines.some((l) => /No businesses passed every filter/.test(l)));
  assert.ok(o.reporter.lines.some((l) => /Left out: .*solar panels/.test(l)));
});

test("Ctrl-C mid-crawl writes what is done", async () => {
  const ctrl = new AbortController();
  const hang: Fetch = () => new Promise(() => {});
  const f = fakeFetch(routes({ "https://delta-roofing.example/": () => hang("") as Promise<Response> }));
  const o = opts({ fetch: f, signal: ctrl.signal, concurrency: 1 });
  setTimeout(() => ctrl.abort(), 150);
  const s = await run(roofers(), {}, o);
  assert.equal(s.interrupted, true);
  const names = readCsv(s.file!).map((r) => r.name);
  assert.deepEqual(names, ["Alpha Roofing", "Bravo Roofs", "Charlie Roof Co"]);
  assert.ok(o.reporter.lines.some((l) => /Stopped: saving the 3 businesses/.test(l)));
});

test("dry run looks up the places and searches nothing", async () => {
  const f = fakeFetch(routes());
  const s = await run(roofers(), {}, opts({ fetch: f, dryRun: true }));
  assert.equal(s.areas[0].label, "Testville, Test County, Texas, United States");
  assert.equal(s.file, null);
  assert.ok(!f.calls.some((c) => c.url === OVERPASS));
});

test("source google without a key, or osm without tags, is one plain message", async () => {
  await assert.rejects(run(roofers({ source: "google" }), {}, opts()), (e: Error) => e instanceof UserError && /GOOGLE_MAPS_API_KEY/.test(e.message));
  await assert.rejects(run(roofers({ osm: { tags: [] } }), {}, opts()), (e: Error) => e instanceof UserError && /no "osm.tags"/.test(e.message));
  await assert.rejects(run(roofers(), { GOOGLE_MAPS_API_KEY: "k", GOOGLE_MONTHLY_CAP: "lots" }, opts()), /whole number/);
});

test("Google path: a key switches source, rows carry only the place id and the site's own details", async () => {
  const places: FakePlace[] = [
    { id: "ChIJalpha", lat: 30.1, lng: -97.9, websiteUri: "https://alpha-roofing.example", rating: 4.8, userRatingCount: 210 },
    { id: "ChIJalpha2", lat: 30.3, lng: -97.7, websiteUri: "https://www.alpha-roofing.example/", rating: 4.8, userRatingCount: 210 },
    { id: "ChIJlow", lat: 30.2, lng: -97.8, websiteUri: "https://delta-roofing.example", rating: 3.1, userRatingCount: 12 },
    { id: "ChIJclosed", lat: 30.2, lng: -97.7, websiteUri: "https://bravo-roofs.example", rating: 4.9, userRatingCount: 50, businessStatus: "CLOSED_PERMANENTLY" },
  ];
  const google = fakePlaces(places, { key: "k" });
  const site = fakeFetch(routes());
  const f = ((url: string, init?: RequestInit) => (url === ENDPOINT ? google(url, init) : site(url, init))) as Fetch;
  const o = opts({ fetch: f });
  const s = await run(roofers({ filters: { minRating: 4.5 } }), { GOOGLE_MAPS_API_KEY: "k" }, o);
  assert.equal(s.source, "google");
  assert.equal(s.googleRequests, 1);
  assert.deepEqual(s.dropped, { "same website as another listing": 1, "rating too low": 1, closed: 1 });
  const rows = readCsv(s.file!);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].source_id, "ChIJalpha");
  assert.equal(rows[0].name, "Alpha Roofing", "the site's own name");
  assert.equal(rows[0].maps_link, "https://www.google.com/maps/place/?q=place_id:ChIJalpha");
  assert.equal(rows[0].address, "");
  assert.ok(!Object.values(rows[0]).some((v) => v.includes("4.8") || v.includes("210")));
  assert.equal(JSON.parse(readFileSync(join(dir, "usage.json"), "utf8"))["2026-12"], 1);
  assert.ok(o.reporter.lines.some((l) => /Google requests: 1 this run, 1 of the 900/.test(l)));
});

test("the AI question keeps the yes answers; without credentials it's skipped, not fatal", async () => {
  const yesFor = new Set(["Alpha Roofing", "Delta Roofing"]);
  const ai = {
    messages: {
      parse: async (p: { messages: { content: string }[] }) => {
        const name = /Business: (.*)/.exec(p.messages[0].content)![1];
        return { stop_reason: "end_turn", parsed_output: { answer: yesFor.has(name) ? "yes" : "no", reason: "Says so on the site." } };
      },
    },
  } as never;
  const s = await run(roofers({ ai: { question: "Do they install metal roofs?" } }), {}, opts({ fetch: fakeFetch(routes()), ai }));
  const rows = readCsv(s.file!);
  assert.deepEqual(rows.map((r) => [r.name, r.ai_answer]), [["Alpha Roofing", "yes"], ["Delta Roofing", "yes"]]);
  assert.equal(s.dropped["AI answered no"], 1);
  assert.equal(s.dropped["AI answered unsure"], 2, "no site text to read: Charlie (no site) and Echo (a Facebook page)");

  const noCreds = { messages: { parse: async () => { throw new UserError("needs credentials"); } } } as never;
  const o = opts({ fetch: fakeFetch(routes()), ai: noCreds });
  const s2 = await run(roofers({ ai: { question: "Metal roofs?" } }), {}, o);
  assert.equal(readCsv(s2.file!).length, 5);
  assert.ok(o.reporter.lines.some((l) => /AI check was skipped: needs credentials/.test(l)));
});

test("a second run in the same minute doesn't overwrite the first", async () => {
  await run(roofers(), {}, opts({ fetch: fakeFetch(routes()) }));
  resetRateLimit();
  const s = await run(roofers(), {}, opts({ fetch: fakeFetch(routes()) }));
  assert.match(s.file!, /roofers-2026-12-05-1432-2\.csv$/);
  assert.equal(readdirSync(join(dir, "results")).length, 2);
});

test("command-line flags", () => {
  assert.deepEqual(parseArgs(["searches/x.json", "--source", "google", "--dry-run"]), { file: "searches/x.json", source: "google", dryRun: true, help: false });
  assert.equal(parseArgs(["--source=osm", "a.json"]).source, "osm");
  assert.throws(() => parseArgs(["a.json", "--source", "bing"]), /"osm" or "google"/);
  assert.throws(() => parseArgs(["a.json", "--fast"]), /Unknown option --fast/);
  assert.throws(() => parseArgs(["a.json", "b.json"]), /one search file/);
});

test("filters come before repeats: a closed listing doesn't push out the open one with the same website", async () => {
  const places: FakePlace[] = [
    { id: "ChIJold", lat: 30.1, lng: -97.9, websiteUri: "https://alpha-roofing.example", rating: 4.9, userRatingCount: 10, businessStatus: "CLOSED_PERMANENTLY" },
    { id: "ChIJnew", lat: 30.3, lng: -97.7, websiteUri: "https://alpha-roofing.example", rating: 4.9, userRatingCount: 10 },
  ];
  const google = fakePlaces(places, { key: "k" });
  const site = fakeFetch(routes());
  const f = ((url: string, init?: RequestInit) => (url === ENDPOINT ? google(url, init) : site(url, init))) as Fetch;
  const s = await run(roofers(), { GOOGLE_MAPS_API_KEY: "k" }, opts({ fetch: f }));
  assert.deepEqual(readCsv(s.file!).map((r) => r.source_id), ["ChIJnew"]);
  assert.deepEqual(s.dropped, { closed: 1 });
});

test("businesses whose website is a page on a booking platform aren't merged into one", async () => {
  const barbers = {
    elements: [
      node(20, { name: "Fade House", shop: "hairdresser", website: "https://booksy.com/en-us/1_fade-house" }),
      node(21, { name: "Clip Joint", shop: "hairdresser", website: "https://booksy.com/en-us/2_clip-joint" }),
    ],
  };
  const s = await run(roofers({ osm: { tags: ["shop=hairdresser"] } }), {}, opts({ fetch: fakeFetch(routes({ [OVERPASS]: json(barbers) })) }));
  const rows = readCsv(s.file!);
  assert.deepEqual(rows.map((r) => r.name), ["Fade House", "Clip Joint"]);
  assert.equal(rows[0].site_note, "not the business's own site");
});

test("a place that fails after another found businesses is skipped, and the rest is saved", async () => {
  let n = 0;
  const f = fakeFetch(routes({ [OVERPASS]: () => (n++ === 0 ? json(overpass) : new Response(JSON.stringify({ remark: "runtime error: Query timed out" }), { status: 200 })) }));
  const o = opts({ fetch: f });
  const s = await run(roofers({ where: ["Testville, TX", "Otherville, TX"] }), {}, o);
  assert.equal(readCsv(s.file!).length, 5);
  assert.ok(o.reporter.lines.some((l) => /Otherville, TX: skipped\. OpenStreetMap's search ran out of time/.test(l)));
});

test("an AI check that fails for every business is reported and skipped, not counted as 'unsure'", async () => {
  const down = { messages: { parse: async () => { throw new Error("Connection error."); } } } as never;
  const o = opts({ fetch: fakeFetch(routes()), ai: down });
  const s = await run(roofers({ ai: { question: "Metal roofs?" } }), {}, o);
  assert.equal(readCsv(s.file!).length, 5);
  assert.ok(o.reporter.lines.some((l) => /AI check was skipped: every AI request failed \(Connection error\.\)/.test(l)));
});

test("the real tool checks every site's DNS against private addresses; tests opt in", () => {
  const f = fakeFetch({});
  const l = async () => ["127.0.0.1"];
  assert.equal(siteLookup({}), systemLookup, "the CLI passes neither fetch nor lookup");
  assert.equal(siteLookup({ fetch: f }), undefined);
  assert.equal(siteLookup({ fetch: f, lookup: l }), l);
});
