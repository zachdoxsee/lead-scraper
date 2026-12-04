import { test } from "node:test";
import assert from "node:assert/strict";
import { crawl, blocked, isOwnSite } from "../src/crawl.ts";
import { fakeFetch, html, redirect, text } from "./helpers.ts";

const HOME = `<title>Acme Roofing</title><a href="mailto:info@acmeroofing.com">Email</a><a href="/contact">Contact</a>`;
const CONTACT = `<p>Call (512) 867-5309 or email office@acmeroofing.com</p>`;

test("reads home and contact pages and records where each detail was found", async () => {
  const f = fakeFetch({
    "https://acmeroofing.com/robots.txt": text("User-agent: *\nDisallow: /admin"),
    "https://acmeroofing.com/": HOME,
    "https://acmeroofing.com/contact": CONTACT,
  });
  const r = await crawl("acmeroofing.com", { country: "US", fetch: f });
  assert.ok(r.ok);
  assert.deepEqual(r.pages, ["https://acmeroofing.com/", "https://acmeroofing.com/contact"]);
  assert.equal(r.sources["office@acmeroofing.com"], "https://acmeroofing.com/contact");
  assert.equal(r.sources["+15128675309"], "https://acmeroofing.com/contact");
  assert.equal(f.calls.filter((c) => c.url.endsWith("/robots.txt")).length, 1, "robots.txt fetched once per site");
  const ua = (f.calls[0].init?.headers as Record<string, string>)["user-agent"];
  assert.match(ua, /^lead-scraper\//);
});

test("robots.txt that disallows us stops the crawl before the page is fetched", async () => {
  const f = fakeFetch({ "https://a.com/robots.txt": text("User-agent: lead-scraper\nDisallow: /"), "https://a.com/": HOME });
  const r = await crawl("https://a.com/", { country: "US", fetch: f });
  assert.deepEqual(r, { ok: false, error: "robots.txt disallows" });
  assert.ok(!f.calls.some((c) => c.url === "https://a.com/"));
});

test("robots.txt 404 allows; 503 or unreachable disallows (RFC 9309)", async () => {
  const ok = await crawl("https://a.com/", { country: null, fetch: fakeFetch({ "https://a.com/robots.txt": text("", 404), "https://a.com/": HOME }) });
  assert.equal(ok.ok, true);
  const down = await crawl("https://b.com/", { country: null, fetch: fakeFetch({ "https://b.com/robots.txt": text("", 503), "https://b.com/": HOME }) });
  assert.deepEqual(down, { ok: false, error: "robots.txt disallows" });
});

test("a redirect to a private address is blocked", async () => {
  const f = fakeFetch({ "https://a.com/robots.txt": text("", 404), "https://a.com/": redirect("http://127.0.0.1/admin") });
  assert.deepEqual(await crawl("https://a.com/", { country: null, fetch: f }), { ok: false, error: "blocked host" });
});

test("redirect loops, PDFs, 403 walls and profile pages come back as reasons", async () => {
  const loop = fakeFetch({ "https://a.com/robots.txt": text("", 404), "https://a.com/*": ({ url }) => redirect(url + "x") });
  assert.deepEqual(await crawl("https://a.com/", { country: null, fetch: loop }), { ok: false, error: "too many redirects" });
  const pdf = fakeFetch({ "https://a.com/robots.txt": text("", 404), "https://a.com/": new Response("%PDF", { headers: { "content-type": "application/pdf" } }) });
  assert.deepEqual(await crawl("https://a.com/", { country: null, fetch: pdf }), { ok: false, error: "not a web page" });
  const wall = fakeFetch({ "https://a.com/robots.txt": text("", 404), "https://a.com/": html("Just a moment...", 403) });
  assert.deepEqual(await crawl("https://a.com/", { country: null, fetch: wall }), { ok: false, error: "http 403" });
  assert.deepEqual(await crawl("https://www.facebook.com/acme", { country: null, fetch: fakeFetch({}) }), { ok: false, error: "not the business's own site" });
});

test("an unreachable site is a reason, not an exception", async () => {
  const r = await crawl("https://gone.example/", { country: null, fetch: fakeFetch({}) });
  assert.equal(r.ok, false);
});

test("a body that never finishes times out instead of hanging", { timeout: 5_000 }, async () => {
  const f = fakeFetch({
    "https://a.com/robots.txt": text("", 404),
    "https://a.com/": () => new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode("<title>x")); } }), { headers: { "content-type": "text/html" } }),
  });
  assert.deepEqual(await crawl("https://a.com/", { country: null, fetch: f, timeoutMs: 200 }), { ok: false, error: "timed out" });
});

test("blocked hosts and own-site check", () => {
  for (const h of ["localhost", "10.0.0.1", "192.168.1.1", "172.20.0.1", "169.254.169.254", "100.64.0.1", "::1", "fd00::1", "printer.local"]) assert.equal(blocked(h), true, h);
  for (const h of ["acme.com", "8.8.8.8", "172.32.0.1"]) assert.equal(blocked(h), false, h);
  assert.equal(isOwnSite("https://www.yelp.co.uk/biz/x"), false);
  assert.equal(isOwnSite("https://linktr.ee/acme"), false);
  assert.equal(isOwnSite("https://acme.com"), true);
});
