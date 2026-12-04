import { test } from "node:test";
import assert from "node:assert/strict";
import { parseRobots, robotsAllows } from "../src/robots.ts";

test("an empty file or no matching group allows everything", () => {
  assert.equal(robotsAllows(parseRobots(""), "/anything"), true);
  assert.equal(robotsAllows(parseRobots("User-agent: Googlebot\nDisallow: /"), "/"), true);
});

test("our own group beats the * group", () => {
  const r = parseRobots("User-agent: *\nDisallow: /\n\nUser-agent: lead-scraper\nAllow: /");
  assert.equal(robotsAllows(r, "/contact"), true);
  const r2 = parseRobots("User-agent: *\nAllow: /\n\nUser-agent: Lead-Scraper/1.0\nDisallow: /");
  assert.equal(robotsAllows(r2, "/contact"), false);
});

test("longest match wins and Allow wins a tie", () => {
  const r = parseRobots("User-agent: *\nDisallow: /private\nAllow: /private/contact\nDisallow: /tie\nAllow: /tie");
  assert.equal(robotsAllows(r, "/private/x"), false);
  assert.equal(robotsAllows(r, "/private/contact"), true);
  assert.equal(robotsAllows(r, "/tie"), true);
});

test("wildcards, end anchors, comments and an empty Disallow", () => {
  const r = parseRobots("# hi\nUser-agent: *  # all\nDisallow: /*.pdf$\nDisallow: /search*q=\nDisallow:\n");
  assert.equal(robotsAllows(r, "/menu.pdf"), false);
  assert.equal(robotsAllows(r, "/menu.pdf?x=1"), true);
  assert.equal(robotsAllows(r, "/search?q=roof"), false);
  assert.equal(robotsAllows(r, "/"), true);
});

test("consecutive user-agent lines share one group", () => {
  const r = parseRobots("User-agent: a\nUser-agent: lead-scraper\nDisallow: /x");
  assert.equal(robotsAllows(r, "/x"), false);
});
