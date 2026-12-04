import { test } from "node:test";
import assert from "node:assert/strict";
import { cell, chooseEmail, COLUMNS, rowOf, toCsv } from "../src/csv.ts";
import { business, lead, site } from "./factories.ts";

/** A tiny RFC 4180 reader, to prove the file round-trips. */
function parse(csv: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < csv.length; i++) {
    const ch = csv[i];
    if (quoted) {
      if (ch === '"' && csv[i + 1] === '"') (field += '"'), i++;
      else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") row.push(field), (field = "");
    else if (ch === "\r" && csv[i + 1] === "\n") row.push(field), rows.push(row), (row = []), (field = ""), i++;
    else field += ch;
  }
  return rows;
}

test("formulas in website text can't run in a spreadsheet", () => {
  assert.equal(cell('=HYPERLINK("http://evil","click")'), `"'=HYPERLINK(""http://evil"",""click"")"`);
  assert.equal(cell("+1 for quality"), "'+1 for quality");
  assert.equal(cell("-cheap-"), "'-cheap-");
  assert.equal(cell("@everyone"), "'@everyone");
  assert.equal(cell("\tTabbed"), "'\tTabbed");
  assert.equal(cell("+15125550123", "phone"), "+15125550123");
  assert.equal(cell("Plain text"), "Plain text");
});

test("the file has a BOM, a header and one row per lead, and round-trips", () => {
  const nasty = lead({
    site: site({ name: 'Joe\'s "Best" Roofing, LLC', description: "Line one\nLine two\r\nLine three" }),
    email: "joe@example-roofing.com",
    phone: "+15125550123",
    otherPhones: ["+15125550124"],
  });
  const csv = toCsv([nasty, lead()]);
  assert.ok(csv.startsWith("﻿"));
  const rows = parse(csv.slice(1));
  assert.equal(rows.length, 3);
  assert.deepEqual(rows[0], [...COLUMNS]);
  const r = Object.fromEntries(COLUMNS.map((c, i) => [c, rows[1][i]]));
  assert.equal(rows[1].length, COLUMNS.length);
  assert.equal(r.name, "Example Roofing", "OSM's name wins for OSM rows");
  assert.equal(r.summary, "Line one\nLine two\nLine three");
  assert.equal(r.phone, "+15125550123");
  assert.equal(r.other_phones, "+15125550124");
  assert.equal(r.data_credit, "© OpenStreetMap contributors");
  assert.equal(r.online_booking, "none found");
});

test("Google rows carry only the place id, a Maps link and what the business's own site says", () => {
  const g = lead({
    business: business({ source: "google", sourceId: "ChIJabc", mapsLink: "https://www.google.com/maps/place/?q=place_id:ChIJabc", osm: undefined, facts: { rating: 4.8, reviews: 120 } }),
    site: site({ name: "Acme Plumbing" }),
  });
  const r = rowOf(g);
  assert.equal(r.name, "Acme Plumbing");
  assert.equal(r.address, "");
  assert.equal(r.source, "Google Maps");
  assert.equal(r.source_id, "ChIJabc");
  assert.equal(r.data_credit, "");
  assert.ok(!Object.values(r).some((v) => v.includes("4.8") || v.includes("120")), "no Google rating or review count in the row");
});

test("a lead whose site couldn't be read still has a row, with the reason", () => {
  const r = rowOf(lead({ site: null, siteNote: "robots.txt disallows" }));
  assert.equal(r.website, "https://example-roofing.com");
  assert.equal(r.online_booking, "");
  assert.equal(r.site_note, "robots.txt disallows");
});

test("chooseEmail prefers the site's own-domain address and keeps the rest", () => {
  const { email, others } = chooseEmail(["joe@gmail.com", "info@example-roofing.com"], "Office@Example-Roofing.com ", "https://example-roofing.com/");
  assert.equal(email, "info@example-roofing.com");
  assert.deepEqual(others.sort(), ["joe@gmail.com", "office@example-roofing.com"]);
  assert.deepEqual(chooseEmail([], null, null), { email: null, others: [] });
});

test("a Google row whose site couldn't be read doesn't carry Google's website field", () => {
  const g = lead({ business: business({ source: "google", sourceId: "ChIJx", osm: undefined, website: "https://from-google.example" }), site: null, siteNote: "timed out" });
  assert.equal(rowOf(g).website, "");
  assert.equal(rowOf(lead({ site: null })).website, "https://example-roofing.com", "OpenStreetMap's website field may be kept");
});
