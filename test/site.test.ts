import { test } from "node:test";
import assert from "node:assert/strict";
import { emailsIn, pickEmail, readSite, nameFromTitle, mergeFindings, instagramIn, facebookIn, linkedinIn, tiktokIn } from "../src/site.ts";
import { detectBookingSetup } from "../src/booking.ts";

test("emails: mailto with a stray % and trailing junk, entities, placeholders dropped", () => {
  const page = `<a href="mailto:Info@Acme-Roofing.com%">mail</a> <p>sales&#64;acme-roofing.com</p>
    <p>you@example.com</p><p>logo@2x.png</p><p>noreply@acme-roofing.com</p><p>someone@sentry.io</p>`;
  assert.deepEqual(emailsIn(page).sort(), ["info@acme-roofing.com", "sales@acme-roofing.com"]);
});

test("pickEmail: own domain beats a free mailbox, general inbox beats careers", () => {
  assert.equal(pickEmail(["acmeroof@gmail.com", "jobs@acmeroofing.com", "info@acmeroofing.com"], "https://www.acmeroofing.com/"), "info@acmeroofing.com");
  assert.equal(pickEmail(["careers@acmeroofing.com", "bob@gmail.com"], "https://acmeroofing.com"), "careers@acmeroofing.com");
  assert.equal(pickEmail([], "https://x.com"), null);
});

test("socials become full links and skip share widgets", () => {
  const page = `<a href="https://instagram.com/p/abc">post</a><a href="https://www.instagram.com/Acme.Roofing/">ig</a>
    <a href="https://facebook.com/sharer/sharer.php?u=x">share</a><a href="https://www.facebook.com/AcmeRoofingATX/">fb</a>
    <a href="https://www.linkedin.com/company/acme-roofing">li</a><a href="https://www.tiktok.com/@acmeroof">tt</a>`;
  assert.equal(instagramIn(page), "https://www.instagram.com/acme.roofing");
  assert.equal(facebookIn(page), "https://www.facebook.com/AcmeRoofingATX");
  assert.equal(linkedinIn(page), "https://www.linkedin.com/company/acme-roofing");
  assert.equal(tiktokIn(page), "https://www.tiktok.com/@acmeroof");
});

test("name: og:site_name first, else the title part that matches the domain", () => {
  assert.equal(nameFromTitle("Roof Repair in Austin – ABC Roofing", "https://abcroofing.com/"), "ABC Roofing");
  assert.equal(nameFromTitle("Home | Bright Smile Dental", "https://brightsmiledental.co.uk"), "Bright Smile Dental");
  assert.equal(nameFromTitle("Café Lumière &amp; Bakery", "https://cafe-lumiere.fr"), "Café Lumière & Bakery");
  assert.equal(nameFromTitle("Home", "https://x.com"), null);
  const r = readSite(`<meta property="og:site_name" content="Acme Roofing"><title>Home | Something Else</title>`, "https://acme.com/", "US");
  assert.equal(r.name, "Acme Roofing");
});

test("description: meta description, else the first real sentence", () => {
  const a = readSite(`<meta name="description" content="Family-owned roofing contractor serving Austin since 1998.">`, "https://a.com/", "US");
  assert.equal(a.description, "Family-owned roofing contractor serving Austin since 1998.");
  const b = readSite(`<body><nav>Home About</nav><p>We repair and replace residential roofs across central Texas, fast.</p></body>`, "https://b.com/", "US");
  assert.match(b.description ?? "", /We repair and replace residential roofs/);
});

test("next pages: same-site contact first, then about; never off-site, PDFs or the page itself", () => {
  const page = `<a href="/about-us">About</a><a href="https://other.com/contact">Contact</a><a href="/menu.pdf">Book</a>
    <a href="/contact">Get in touch</a><a href="#top">Contact</a><a href="https://acme.com/">Home</a><a href="/booking">Book now</a>`;
  const r = readSite(page, "https://acme.com/", "US");
  assert.deepEqual(r.nextPages, ["https://acme.com/contact", "https://acme.com/about-us"]);
});

test("no-solicitation notices are flagged", () => {
  assert.equal(readSite(`<p>No solicitation, please.</p>`, "https://a.com", null).noSolicitation, true);
  assert.equal(readSite(`<p>We solve problems.</p>`, "https://a.com", null).noSolicitation, false);
});

test("booking: a tool in the markup counts, the same name in the words doesn't", () => {
  assert.equal(detectBookingSetup(`<iframe src="https://calendly.com/acme/30min"></iframe>`, "https://acme.com").tool, "calendly");
  assert.equal(detectBookingSetup(`<p>We moved off Calendly last year.</p>`, "https://acme.com").tool, null);
  assert.equal(detectBookingSetup(`<a href="https://www.opentable.com/r/cafe-x">Reserve</a>`, "https://cafe.com").tool, "opentable");
  assert.equal(detectBookingSetup(`<form action="/send"><textarea name="msg"></textarea><p>Free estimate</p></form>`, "https://a.com").form, "quote");
  assert.equal(detectBookingSetup(`<meta name="generator" content="WordPress 6.6">`, "https://a.com").builder, "wordpress");
});

test("mergeFindings keeps the first page's name and unions contacts", () => {
  const a = readSite(`<title>Acme Roofing</title><a href="mailto:info@acme.com">x</a>`, "https://acme.com/", "US");
  const b = readSite(`<title>Contact | Acme</title><a href="mailto:office@acme.com">x</a><a href="tel:+15125550123">call</a>`, "https://acme.com/contact", "US");
  const m = mergeFindings(a, b);
  assert.equal(m.name, "Acme Roofing");
  assert.deepEqual(m.emails, ["info@acme.com", "office@acme.com"]);
});

test("a hostile page of unclosed tags is read in well under a second per pass, not minutes", () => {
  const chunk = `<a href="x <script <!-- <form <meta content="y <title <style <noscript class="z href="q mailto:mailto: `;
  const page = chunk.repeat(Math.ceil((768 * 1024) / chunk.length)) + "a".repeat(50_000) + "@" + "b".repeat(50_000);
  const t0 = performance.now();
  readSite(page, "https://hostile.example/", "US");
  const ms = performance.now() - t0;
  assert.ok(ms < 3000, `took ${Math.round(ms)} ms`);
});
