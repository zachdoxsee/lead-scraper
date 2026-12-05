import { test } from "node:test";
import assert from "node:assert/strict";
import { crawl, blocked, decodeBody, isOwnSite } from "../src/crawl.ts";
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
  assert.deepEqual(down, { ok: false, error: "server error (http 503)" }, "a site that's down isn't reported as blocking us");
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
  for (const h of ["localhost", "localhost.", "10.0.0.1", "192.168.1.1", "172.20.0.1", "169.254.169.254", "100.64.0.1", "::1", "[::1]", "::7f00:1", "::ffff:7f00:1", "64:ff9b::7f00:1", "fec0::1", "fe80::1", "fd00::1", "printer.local", "router.lan."]) assert.equal(blocked(h), true, h);
  for (const h of ["acme.com", "8.8.8.8", "172.32.0.1"]) assert.equal(blocked(h), false, h);
  assert.equal(isOwnSite("https://www.yelp.co.uk/biz/x"), false);
  assert.equal(isOwnSite("https://linktr.ee/acme"), false);
  assert.equal(isOwnSite("https://acme.com"), true);
});

test("a name that resolves to a private address is blocked, at every hop", async () => {
  const lookup = async (host: string) => (host === "evil.example" || host === "rebind.example" ? ["127.0.0.1"] : ["93.184.216.34"]);
  const f = fakeFetch({ "https://a.com/robots.txt": text("", 404), "https://a.com/": HOME, "https://evil.example/": HOME });
  assert.deepEqual(await crawl("https://evil.example/", { country: null, fetch: f, lookup }), { ok: false, error: "blocked host" });
  const hop = fakeFetch({ "https://a.com/robots.txt": text("", 404), "https://a.com/": redirect("https://rebind.example/") });
  assert.deepEqual(await crawl("https://a.com/", { country: null, fetch: hop, lookup }), { ok: false, error: "blocked host" });
  assert.ok(!hop.calls.some((c) => c.url.includes("rebind.example")), "never fetched");
  const nx = async () => {
    throw Object.assign(new Error("nx"), { code: "ENOTFOUND" });
  };
  assert.deepEqual(await crawl("https://gone.example/", { country: null, fetch: f, lookup: nx }), { ok: false, error: "unreachable" });
});

test("a site that's down or slow says so, rather than blaming robots.txt", async () => {
  const dead = fakeFetch({});
  assert.deepEqual(await crawl("https://dead.example/", { country: null, fetch: dead }), { ok: false, error: "unreachable" });
});

test("a broken redirect or a non-UTF-8 link never throws", async () => {
  const bad = fakeFetch({ "https://a.com/robots.txt": text("", 404), "https://a.com/": new Response(null, { status: 302, headers: { location: "http://" } }) });
  assert.deepEqual(await crawl("https://a.com/", { country: null, fetch: bad }), { ok: false, error: "bad redirect" });
  const latin = fakeFetch({ "https://b.com/robots.txt": text("", 404), "https://b.com/": html(`<a href="/caf%E9">Café</a><a href="/contact%">Contact</a> hello@b.com`) });
  const r = await crawl("https://b.com/", { country: null, fetch: latin });
  assert.equal(r.ok, true);
});

test("a page in another encoding is read in that encoding", async () => {
  const bytes = new Uint8Array([...Buffer.from("<html><head><title>Caf"), 0xe9, ...Buffer.from(" Lumi"), 0xe8, ...Buffer.from("re</title></head><body>x</body></html>")]);
  const f = fakeFetch({ "https://c.com/robots.txt": text("", 404), "https://c.com/": new Response(bytes, { headers: { "content-type": "text/html; charset=iso-8859-1" } }) });
  const r = await crawl("https://c.com/", { country: null, fetch: f });
  assert.ok(r.ok && r.site.name === "Café Lumière", r.ok ? r.site.name ?? "" : r.error);
});

test("booking and listing platforms aren't anyone's own site", () => {
  for (const u of ["https://booksy.com/en-us/123_fade-house", "https://www.vagaro.com/clipjoint", "https://www.opentable.com/r/joes", "https://www.fresha.com/a/x", "https://order.toasttab.com/online/joes"]) assert.equal(isOwnSite(u), false, u);
});

test("a page that says UTF-16 in its own markup is read as UTF-8, as browsers do", () => {
  const bytes = new TextEncoder().encode(`<meta charset="utf-16"><p>Café hours</p>`);
  assert.match(decodeBody(bytes, "text/html"), /Café hours/);
});
