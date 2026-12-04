import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_FILTERS, DEFAULT_LIMITS, loadSearch, parseSearch } from "../src/config.ts";
import { UserError } from "../src/http.ts";

const minimal = { what: "roofing contractor", where: ["Austin, TX"], osm: { tags: ["craft=roofer"] } };

test("a minimal search file gets the defaults", () => {
  const s = parseSearch(minimal, "roofers");
  assert.equal(s.name, "roofers");
  assert.equal(s.source, "auto");
  assert.deepEqual(s.filters, DEFAULT_FILTERS);
  assert.deepEqual(s.limits, DEFAULT_LIMITS);
  assert.equal(s.ai, null);
  assert.deepEqual(s.osm, { tags: ["craft=roofer"], nameMatches: undefined });
});

test("a single place can be written as text", () => {
  assert.deepEqual(parseSearch({ ...minimal, where: "Leeds, UK" }).where, ["Leeds, UK"]);
});

test("every problem is reported at once, in plain words", () => {
  const err = (() => {
    try {
      parseSearch({ wat: "typo", where: [], filters: { minRating: 6, builder: ["frontpage"], colour: "red" }, limits: { maxBusinesses: 0 } });
    } catch (e) {
      return e as Error;
    }
  })();
  assert.ok(err instanceof UserError);
  assert.match(err.message, /7 problems/);
  for (const bit of [/Unknown field "wat"/, /"what" is missing/, /"where" is empty/, /minRating" must be a number from 0 to 5/, /Known builders/, /Unknown filter "colour"/, /maxBusinesses" must be a number from 1/]) {
    assert.match(err.message, bit);
  }
});

test("contradictions are caught", () => {
  assert.throws(() => parseSearch({ ...minimal, filters: { minRating: 4.5, maxRating: 4 } }), /higher than "filters.maxRating"/);
  assert.throws(() => parseSearch({ ...minimal, filters: { website: "none", email: "required" } }), /need a website/);
  assert.throws(() => parseSearch({ ...minimal, source: "osm", osm: { tags: [] } }), /"osm.tags" is empty/);
  assert.throws(() => parseSearch({ ...minimal, source: "bing" }), /"source" must be one of/);
  assert.throws(() => parseSearch({ ...minimal, filters: { operationalOnly: "yes" } }), /true or false/);
});

test("the name is made safe for a file name", () => {
  assert.equal(parseSearch({ ...minimal, name: "Pizza in São Paulo!" }).name, "Pizza-in-S-o-Paulo");
  assert.equal(parseSearch({ ...minimal, name: "../../etc/passwd" }).name, "..-..-etc-passwd");
  assert.equal(parseSearch({ ...minimal, name: "///" }).name, "search");
});

test("the AI question keeps yes answers unless told otherwise", () => {
  assert.deepEqual(parseSearch({ ...minimal, ai: { question: "Do they do commercial roofs?" } }).ai, { question: "Do they do commercial roofs?", keep: "yes" });
  assert.equal(parseSearch({ ...minimal, ai: { question: "Family owned?", keep: "any" } }).ai?.keep, "any");
  assert.throws(() => parseSearch({ ...minimal, ai: { keep: "yes" } }), /"ai.question" is missing/);
});

test("loadSearch names the file in its errors and takes the name from it", () => {
  const dir = mkdtempSync(join(tmpdir(), "ls-"));
  const bad = join(dir, "broken.json");
  writeFileSync(bad, "{ what: ");
  assert.throws(() => loadSearch(bad), (e: Error) => e instanceof UserError && e.message.includes("broken.json") && /valid JSON/.test(e.message));
  assert.throws(() => loadSearch(join(dir, "missing.json")), /Couldn't open/);
  const good = join(dir, "dentists-leeds.json");
  writeFileSync(good, JSON.stringify(minimal));
  assert.equal(loadSearch(good).name, "dentists-leeds");
});

test("whole numbers, ai typos, and a website-less search that needs a website are caught", () => {
  assert.throws(() => parseSearch({ ...minimal, limits: { maxBusinesses: 10.5 } }), /whole number/);
  assert.throws(() => parseSearch({ ...minimal, ai: { question: "Family owned?", keeps: "yes" } }), /Unknown field "ai.keeps"/);
  assert.throws(() => parseSearch({ ...minimal, filters: { website: "none", builder: ["wix"] } }), /need a website/);
  assert.throws(() => parseSearch({ ...minimal, filters: { website: "none" }, ai: { question: "Family owned?" } }), /need a website/);
  assert.throws(() => parseSearch({ ...minimal, ai: "Family owned?" }), /"ai" must be an object/);
});
