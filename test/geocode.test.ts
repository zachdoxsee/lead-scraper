import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { geocode, resetRateLimit } from "../src/geocode.ts";
import { UserError } from "../src/http.ts";
import { fakeFetch, json } from "./helpers.ts";

const AUSTIN = {
  display_name: "Austin, Travis County, Texas, United States",
  boundingbox: ["30.0987", "30.5168", "-97.9367", "-97.5605"],
  osm_type: "relation",
  osm_id: 113314,
  importance: 0.78,
  address: { country_code: "us" },
};
const tmpCache = () => join(mkdtempSync(join(tmpdir(), "ls-")), "geo.json");

beforeEach(() => resetRateLimit());

test("reads the box in Nominatim's south, north, west, east order and caches it", async () => {
  const f = fakeFetch({ "https://nominatim.openstreetmap.org/*": json([AUSTIN]) });
  const cachePath = tmpCache();
  const a = await geocode("Austin, TX", { fetch: f, cachePath });
  assert.deepEqual(a.bbox, { south: 30.0987, west: -97.9367, north: 30.5168, east: -97.5605 });
  assert.equal(a.country, "US");
  assert.equal(a.osmRelation, 113314);
  assert.match(f.calls[0].url, /format=jsonv2/);
  assert.match((f.calls[0].init?.headers as Record<string, string>)["user-agent"], /^lead-scraper\//);
  const again = await geocode("  austin,   tx ", { fetch: f, cachePath });
  assert.equal(f.calls.length, 1, "second lookup comes from the cache");
  assert.equal(again.label, AUSTIN.display_name);
  assert.ok(JSON.parse(readFileSync(cachePath, "utf8"))["austin, tx"]);
});

test("waits at least a second between requests", async () => {
  const f = fakeFetch({ "https://nominatim.openstreetmap.org/*": json([AUSTIN]) });
  const waits: number[] = [];
  let t = 1_000_000;
  const opts = { fetch: f, cachePath: tmpCache(), now: () => t, sleep: async (ms: number) => void waits.push(ms) };
  await geocode("A", opts);
  t += 200;
  await geocode("B", opts);
  assert.equal(waits.length, 1);
  assert.ok(waits[0] >= 800, `waited ${waits[0]} ms`);
});

test("an ambiguous name lists the candidates instead of guessing", async () => {
  const spring = (state: string, importance: number) => ({ ...AUSTIN, osm_id: importance * 1000, display_name: `Springfield, ${state}, United States`, importance });
  const f = fakeFetch({ "https://nominatim.openstreetmap.org/*": json([spring("Illinois", 0.62), spring("Missouri", 0.6), spring("Massachusetts", 0.59), spring("Ohio", 0.4)]) });
  await assert.rejects(geocode("Springfield", { fetch: f, cachePath: tmpCache() }), (e: Error) => {
    assert.ok(e instanceof UserError);
    assert.match(e.message, /Illinois/);
    assert.match(e.message, /Massachusetts/);
    assert.doesNotMatch(e.message, /Ohio/);
    return true;
  });
});

test("a clear favourite is not ambiguous; nothing found is a plain error", async () => {
  const paris = [{ ...AUSTIN, display_name: "Paris, Île-de-France, France", importance: 0.9, address: { country_code: "fr" } }, { ...AUSTIN, display_name: "Paris, Lamar County, Texas, United States", importance: 0.5 }];
  const a = await geocode("Paris", { fetch: fakeFetch({ "https://nominatim.openstreetmap.org/*": json(paris) }), cachePath: tmpCache() });
  assert.equal(a.country, "FR");
  await assert.rejects(geocode("Nowhereville", { fetch: fakeFetch({ "https://nominatim.openstreetmap.org/*": json([]) }), cachePath: tmpCache(), sleep: async () => {} }), /Couldn't find a place called "Nowhereville"/);
});

test("a single point gets a usable box, not a dot", async () => {
  const village = { display_name: "Tinyville, Somewhere", boundingbox: ["10.0", "10.0001", "20.0", "20.0001"], osm_type: "node", osm_id: 1, importance: 0.3, address: { country_code: "gb" } };
  const a = await geocode("Tinyville", { fetch: fakeFetch({ "https://nominatim.openstreetmap.org/*": json([village]) }), cachePath: tmpCache() });
  assert.ok(a.bbox.north - a.bbox.south >= 0.099);
  assert.equal(a.osmRelation, null);
});

test("rate limiting from Nominatim is a plain message", async () => {
  await assert.rejects(geocode("X", { fetch: fakeFetch({ "https://nominatim.openstreetmap.org/*": json({}, 429) }), cachePath: tmpCache() }), /slow down/);
});
