import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { searchGoogle, startBoxes, FIELD_MASK } from "../src/google.ts";
import type { Area } from "../src/business.ts";
import { UserError } from "../src/http.ts";
import { fakePlaces, googleErrorBody, spread } from "./fake-places.ts";

const CITY: Area = { query: "Testville", label: "Testville", country: "US", bbox: { south: 30, west: -98, north: 30.4, east: -97.6 }, osmRelation: null };
const usage = () => join(mkdtempSync(join(tmpdir(), "ls-")), "usage.json");
const base = (fetch: ReturnType<typeof fakePlaces>, more: Partial<Parameters<typeof searchGoogle>[2]> = {}) => ({
  key: "test-key", perRunCap: 100, monthlyCap: 900, usagePath: usage(), storefront: "any" as const, fetch, now: () => new Date("2026-12-05T12:00:00Z"), ...more,
});

test("sends exactly what Google's reference asks for", async () => {
  const f = fakePlaces(spread(5, CITY.bbox));
  await searchGoogle(CITY, "roofing contractor", base(f));
  const r = f.requests[0];
  assert.equal(r.headers["x-goog-api-key"], "test-key");
  assert.equal(r.headers["x-goog-fieldmask"], FIELD_MASK);
  assert.equal(FIELD_MASK, "places.id,places.formattedAddress,places.websiteUri,places.rating,places.userRatingCount,places.businessStatus,places.types,places.pureServiceAreaBusiness,nextPageToken");
  assert.doesNotMatch(FIELD_MASK, /\s/);
  assert.deepEqual(r.body, {
    textQuery: "roofing contractor",
    pageSize: 20,
    locationRestriction: { rectangle: { low: { latitude: 30, longitude: -98 }, high: { latitude: 30.4, longitude: -97.6 } } },
    includePureServiceAreaBusinesses: true,
  });
});

test("a city with 150 businesses: full boxes split until everything is found once", async () => {
  const f = fakePlaces(spread(150, CITY.bbox));
  const r = await searchGoogle(CITY, "roofing contractor", base(f));
  assert.equal(r.businesses.length, 150);
  assert.equal(new Set(r.businesses.map((b) => b.sourceId)).size, 150);
  assert.equal(r.stoppedBy, null);
  assert.equal(r.coveredShare, 1);
  assert.equal(r.requests, f.requests.length);
  assert.ok(f.requests.some((q) => q.body.pageToken), "follows page tokens");
});

test("the per-run cap stops it, keeps what was found, and says how much was covered", async () => {
  const f = fakePlaces(spread(400, CITY.bbox));
  const r = await searchGoogle(CITY, "roofing contractor", base(f, { perRunCap: 5 }));
  assert.equal(f.requests.length, 5);
  assert.equal(r.stoppedBy, "run cap");
  assert.ok(r.businesses.length > 0);
  assert.ok(r.coveredShare < 1);
});

test("the monthly cap holds across runs and resets with the month", async () => {
  const path = usage();
  writeFileSync(path, JSON.stringify({ "2026-12": 900 }));
  const f = fakePlaces(spread(5, CITY.bbox));
  const r = await searchGoogle(CITY, "x", base(f, { usagePath: path }));
  assert.equal(f.requests.length, 0, "no request sent at the cap");
  assert.equal(r.stoppedBy, "monthly cap");
  writeFileSync(path, JSON.stringify({ "2026-11": 900 }));
  const g = fakePlaces(spread(5, CITY.bbox));
  await searchGoogle(CITY, "x", base(g, { usagePath: path }));
  assert.equal(g.requests.length, 1);
  assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), { "2026-11": 900, "2026-12": 1 });
});

test("stops early once enough businesses are found", async () => {
  const f = fakePlaces(spread(400, CITY.bbox));
  const r = await searchGoogle(CITY, "x", base(f, { enough: 30 }));
  assert.equal(r.stoppedBy, "enough businesses");
  assert.ok(r.businesses.length >= 30 && f.requests.length <= 3);
});

test("storefront only leaves out service-area businesses", async () => {
  const f = fakePlaces([...spread(3, CITY.bbox), { id: "sab-1", lat: 30.2, lng: -97.8, pureServiceAreaBusiness: true }]);
  const r = await searchGoogle(CITY, "x", base(f, { storefront: "only" }));
  assert.equal(f.requests[0].body.includePureServiceAreaBusinesses, false);
  assert.equal(r.businesses.length, 3);
});

test("keeps only the place_id and filter facts; a closed business is not operational", async () => {
  const f = fakePlaces([{ id: "closed-1", lat: 30.1, lng: -97.9, businessStatus: "CLOSED_PERMANENTLY", rating: 3.2, userRatingCount: 7, websiteUri: "https://closed.example" }]);
  const [b] = (await searchGoogle(CITY, "x", base(f))).businesses;
  assert.deepEqual(b, {
    source: "google",
    sourceId: "closed-1",
    mapsLink: "https://www.google.com/maps/place/?q=place_id:closed-1",
    website: "https://closed.example",
    facts: { rating: 3.2, reviews: 7, operational: false, storefront: true, types: ["roofing_contractor"] },
  });
  assert.equal("osm" in b, false);
});

test("each kind of Google setup problem becomes one plain sentence", async () => {
  const cases: [number, unknown, RegExp][] = [
    [400, googleErrorBody(400, "INVALID_ARGUMENT", "API key not valid. Please pass a valid API key.", "API_KEY_INVALID"), /isn't valid/],
    [403, googleErrorBody(403, "PERMISSION_DENIED", "Places API (New) has not been used in project 123 before or it is disabled.", "SERVICE_DISABLED"), /isn't turned on/],
    [403, googleErrorBody(403, "PERMISSION_DENIED", "This API method requires billing to be enabled.", "BILLING_DISABLED"), /billing/],
    [403, googleErrorBody(403, "PERMISSION_DENIED", "Requests to this API places.googleapis.com method are blocked.", "API_KEY_SERVICE_BLOCKED"), /restricted/],
    [429, googleErrorBody(429, "RESOURCE_EXHAUSTED", "Quota exceeded for quota metric 'SearchTextRequest'.", "RATE_LIMIT_EXCEEDED"), /quota/],
    [500, googleErrorBody(500, "INTERNAL", "Internal error."), /500 INTERNAL/],
  ];
  for (const [status, body, re] of cases) {
    const f = fakePlaces([], { failWith: { status, body } });
    await assert.rejects(searchGoogle(CITY, "x", base(f)), (e: Error) => e instanceof UserError && re.test(e.message));
  }
  await assert.rejects(searchGoogle(CITY, "x", base(fakePlaces([]), { key: "wrong" })), /isn't valid/);
});

test("boxes wider than Google allows are cut into strips", () => {
  const strips = startBoxes({ south: 10, west: -170, north: 70, east: 170 });
  assert.equal(strips.length, 4);
  assert.ok(strips.every((s) => s.east - s.west <= 90));
  assert.equal(strips[0].west, -170);
  assert.equal(strips[3].east, 170);
});

test("a failure partway through keeps what was found and says what went wrong", async () => {
  const f = fakePlaces(spread(150, CITY.bbox), { failAfter: 4, failWith: { status: 429, body: googleErrorBody(429, "RESOURCE_EXHAUSTED", "Quota exceeded", "RATE_LIMIT_EXCEEDED") } });
  const r = await searchGoogle(CITY, "x", base(f));
  assert.equal(r.stoppedBy, "error");
  assert.ok(r.businesses.length >= 60);
  assert.match(r.problem ?? "", /quota|limit/i);
  assert.ok(r.coveredShare < 1);
});

test("enough counts only the businesses that would be kept", async () => {
  const places = spread(40, CITY.bbox).map((p, i) => ({ ...p, rating: i % 2 ? 4.9 : 3.0 }));
  const r = await searchGoogle(CITY, "x", base(fakePlaces(places), { enough: 15, counts: (b) => (b.facts.rating ?? 0) >= 4.5 }));
  assert.equal(r.stoppedBy, "enough businesses");
  assert.ok(r.businesses.filter((b) => (b.facts.rating ?? 0) >= 4.5).length >= 15);
});
