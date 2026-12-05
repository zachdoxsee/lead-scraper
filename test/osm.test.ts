import { test } from "node:test";
import assert from "node:assert/strict";
import { buildOverpassQuery, searchOsm, tagFilter } from "../src/osm.ts";
import type { Area } from "../src/business.ts";
import { UserError } from "../src/http.ts";
import { fakeFetch, json, text } from "./helpers.ts";

const CITY: Area = { query: "Austin, TX", label: "Austin", country: "US", bbox: { south: 30.1, west: -97.9, north: 30.5, east: -97.5 }, osmRelation: 113314 };
const BOX: Area = { ...CITY, osmRelation: null };

const ELEMENTS = {
  elements: [
    { type: "node", id: 1, lat: 30.2, lon: -97.7, tags: { name: "Lone Star Roofing", craft: "roofer", website: "lonestarroofing.example", phone: "+1 512 867 5309", "addr:housenumber": "12", "addr:street": "Main St", "addr:city": "Austin", "addr:postcode": "78701" } },
    { type: "way", id: 2, center: { lat: 30.3, lon: -97.8 }, tags: { name: "Hill Country Roofs", craft: "roofer", "contact:website": "https://hcroofs.example", "contact:email": "hello@hcroofs.example" } },
    { type: "node", id: 3, lat: 30.2, lon: -97.7, tags: { craft: "roofer" } },
    { type: "node", id: 1, lat: 30.2, lon: -97.7, tags: { name: "Lone Star Roofing", craft: "roofer" } },
  ],
};

test("tag filters: key=value, key alone, patterns, several joined, quotes escaped", () => {
  assert.equal(tagFilter("craft=roofer"), `["craft"="roofer"]`);
  assert.equal(tagFilter("shop"), `["shop"]`);
  assert.equal(tagFilter("cuisine~pizza"), `["cuisine"~"pizza",i]`);
  assert.equal(tagFilter("amenity=restaurant&cuisine=pizza"), `["amenity"="restaurant"]["cuisine"="pizza"]`);
  assert.equal(tagFilter('name=Joe"s'), `["name"="Joe\\"s"]`);
});

test("query follows the real border for a relation, a box otherwise", () => {
  const q = buildOverpassQuery(CITY, { tags: ["craft=roofer"], nameMatches: "roof" });
  assert.match(q, /^\[out:json\]\[timeout:\d+\];/);
  assert.match(q, /area\(id:3600113314\)->\.a;/);
  assert.match(q, /nwr\["craft"="roofer"\]\(area\.a\);/);
  assert.match(q, /\(\n  nwr\["shop"\]\(area\.a\);[\s\S]*\)->\.b;/);
  assert.match(q, /nwr\.b\["name"~"roof",i\];/);
  assert.match(q, /out center tags;$/);
  const b = buildOverpassQuery(BOX, { tags: ["craft=roofer"] });
  assert.doesNotMatch(b, /area\(/);
  assert.match(b, /nwr\["craft"="roofer"\]\(30\.1,-97\.9,30\.5,-97\.5\);/);
});

test("parses nodes and ways, keeps OSM's name, phone, email and address, drops nameless and repeats", async () => {
  const f = fakeFetch({ "https://overpass-api.de/api/interpreter": json(ELEMENTS) });
  const found = await searchOsm(CITY, { tags: ["craft=roofer"] }, { fetch: f });
  assert.equal(found.length, 2);
  assert.deepEqual(found[0], {
    source: "osm",
    sourceId: "node/1",
    mapsLink: "https://www.openstreetmap.org/node/1",
    website: "lonestarroofing.example",
    osm: { name: "Lone Star Roofing", phone: "+1 512 867 5309", email: null, address: "12 Main St, Austin, 78701" },
    facts: { rating: null, reviews: null, operational: true, storefront: null, types: ["craft=roofer"] },
  });
  assert.equal(found[1].website, "https://hcroofs.example");
  assert.equal(found[1].osm?.email, "hello@hcroofs.example");
  const sent = f.calls[0];
  assert.equal(sent.init?.method, "POST");
  assert.match(String(sent.init?.body), /^data=/);
  assert.match((sent.init?.headers as Record<string, string>)["user-agent"], /^lead-scraper\//);
});

test("a busy server: waits, tries the next one; when none answers, one more round, then a message naming each", async () => {
  const waits: number[] = [];
  const f = fakeFetch({ "https://a/*": text("busy", 429), "https://b/*": json(ELEMENTS) });
  const found = await searchOsm(CITY, { tags: ["craft=roofer"] }, { fetch: f, mirrors: ["https://a/i", "https://b/i"], sleep: async (ms) => void waits.push(ms) });
  assert.equal(found.length, 2);
  assert.deepEqual(waits, [5000]);
  const down = fakeFetch({ "https://a/*": text("", 504), "https://b/*": text("", 429) });
  const pauses: number[] = [];
  const retries: number[] = [];
  await assert.rejects(
    searchOsm(CITY, { tags: ["craft=roofer"] }, { fetch: down, mirrors: ["https://a/i", "https://b/i"], sleep: async (ms) => void pauses.push(ms), onRetry: (sec) => void retries.push(sec) }),
    (e: Error) => e instanceof UserError && /a: busy or down \(http 504\); b: busy \(too many requests\)/.test(e.message) && /wait a few minutes/.test(e.message),
  );
  assert.equal(down.calls.length, 4, "every server, then a second round");
  assert.deepEqual(pauses, [5000, 30_000, 5000]);
  assert.deepEqual(retries, [30]);
});

test("nothing to look for is a plain message", async () => {
  await assert.rejects(searchOsm(CITY, { tags: [] }, { fetch: fakeFetch({}) }), /no "osm.tags"/);
});

test("an XML error page or a 502 moves to the next server; when all fail the message says why", async () => {
  const xml = new Response(`<?xml version="1.0"?><osm><remark>runtime error: open64: 0 Success /osm3s_osm_base Dispatcher_Client::request_read_and_idx::timeout</remark></osm>`, { status: 200 });
  const f = fakeFetch({ "https://a.example/api": xml, "https://b.example/api": new Response("bad gateway", { status: 502 }) });
  await assert.rejects(searchOsm(CITY, { tags: ["craft=roofer"] }, { fetch: f, sleep: async () => {}, mirrors: ["https://a.example/api", "https://b.example/api"] }), (e: Error) => e instanceof UserError && /a\.example: error page \("runtime error: open64/.test(e.message) && /b\.example: busy or down \(http 502\)/.test(e.message));
  assert.equal(f.calls.length, 4);
  const down = fakeFetch({
    "https://a.example/api": new Response(`<?xml version="1.0"?><osm><meta osm_base=""/><remark>Error: runtime error: open64: 2 No such file or directory /opt/osm/db//osm3s_osm_base</remark></osm>`, { status: 200 }),
    "https://b.example/api": json({ elements: [{ type: "node", id: 7, tags: { name: "Seven Roofing", craft: "roofer" } }] }),
  });
  const got = await searchOsm(CITY, { tags: ["craft=roofer"] }, { fetch: down, sleep: async () => {}, mirrors: ["https://a.example/api", "https://b.example/api"] });
  assert.deepEqual(got.map((b) => b.osm?.name), ["Seven Roofing"], "an error page from one server falls through to the next");
  const junk = fakeFetch({ "https://a.example/api": new Response("<html>Login to the hotel wifi</html>", { status: 200 }) });
  await assert.rejects(searchOsm(CITY, { tags: ["craft=roofer"] }, { fetch: junk, sleep: async () => {}, mirrors: ["https://a.example/api"] }), (e: Error) => e instanceof UserError && /a\.example: error page \("Login to the hotel wifi"\)/.test(e.message));
});

test("a query that runs out of time says so; other runtime errors try the next server; a 400 stops at once", async () => {
  const mirrors = ["https://a.example/api", "https://b.example/api"];
  const slow = fakeFetch({ "https://a.example/api": json({ elements: [], remark: 'runtime error: Query timed out in "query" at line 9 after 181 seconds.' }) });
  await assert.rejects(searchOsm(CITY, { tags: ["craft=roofer"], nameMatches: "roof" }, { fetch: slow, sleep: async () => {}, mirrors }), (e: Error) => e instanceof UserError && /ran out of time.*nameMatches/.test(e.message));
  assert.equal(slow.calls.length, 1, "a slow query is slow everywhere: no second server");
  const busy = fakeFetch({
    "https://a.example/api": json({ elements: [], remark: "runtime error: open64: 0 Success /osm3s_osm_base Dispatcher_Client::request_read_and_idx::timeout" }),
    "https://b.example/api": json(ELEMENTS),
  });
  assert.equal((await searchOsm(CITY, { tags: ["craft=roofer"] }, { fetch: busy, sleep: async () => {}, mirrors })).length, 2);
  const bad = fakeFetch({ "https://a.example/api": new Response("<html><body><p><strong>Error</strong>: line 3: parse error: Unknown type</p></body></html>", { status: 400 }) });
  await assert.rejects(searchOsm(CITY, { tags: ["craft=roofer"] }, { fetch: bad, sleep: async () => {}, mirrors }), (e: Error) => e instanceof UserError && /rejected the query: Error : line 3: parse error/.test(e.message));
  assert.equal(bad.calls.length, 1);
});
