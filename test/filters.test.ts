import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_FILTERS, type Filters } from "../src/config.ts";
import { mentions, passesSite, passesSource } from "../src/filters.ts";
import { business, lead, site } from "./factories.ts";

const f = (over: Partial<Filters>): Filters => ({ ...DEFAULT_FILTERS, ...over });
const why = (v: { ok: boolean; why?: string }) => (v.ok ? "kept" : v.why);

test("closed businesses are dropped unless asked for", () => {
  const closed = business({ facts: { operational: false } });
  assert.equal(why(passesSource(closed, f({}))), "closed");
  assert.equal(why(passesSource(closed, f({ operationalOnly: false }))), "kept");
});

test("website required / none", () => {
  const none = business({ website: null });
  assert.equal(why(passesSource(none, f({ website: "required" }))), "no website");
  assert.equal(why(passesSource(none, f({ website: "none" }))), "kept");
  assert.equal(why(passesSource(business(), f({ website: "none" }))), "has a website");
  const facebookOnly = business({ website: "https://www.facebook.com/acmeroofing" });
  assert.equal(why(passesSource(facebookOnly, f({ website: "required" }))), "only a social or booking page");
  assert.equal(why(passesSource(facebookOnly, f({ website: "none" }))), "kept", "a Facebook page alone is a business without a website");
});

test("ratings, reviews and storefront apply to Google results only", () => {
  const osm = business();
  assert.equal(why(passesSource(osm, f({ minRating: 4.5, minReviews: 50, storefront: "only" }))), "kept");
  const g = (facts: Partial<ReturnType<typeof business>["facts"]>) => business({ source: "google", osm: undefined, facts });
  assert.equal(why(passesSource(g({ rating: 4.2, reviews: 80 }), f({ minRating: 4.5 }))), "rating too low");
  assert.equal(why(passesSource(g({ rating: null, reviews: null }), f({ minRating: 1 }))), "rating too low");
  assert.equal(why(passesSource(g({ rating: 4.9, reviews: 80 }), f({ maxRating: 4 }))), "rating too high");
  assert.equal(why(passesSource(g({ rating: 4.9, reviews: null }), f({ minReviews: 1 }))), "too few reviews");
  assert.equal(why(passesSource(g({ rating: 4.9, reviews: 500 }), f({ maxReviews: 100 }))), "too many reviews");
  assert.equal(why(passesSource(g({ rating: 4.9, reviews: 0 }), f({ maxReviews: 100 }))), "kept");
  assert.equal(why(passesSource(g({ storefront: false }), f({ storefront: "only" }))), "no storefront");
  assert.equal(why(passesSource(g({ storefront: true }), f({ storefront: "exclude" }))), "has a storefront");
  assert.equal(why(passesSource(g({ storefront: true }), f({ storefront: "only" }))), "kept");
});

test("mentions matches whole phrases, any case, across spacing", () => {
  assert.ok(mentions("We do Ceramic   Coating and PPF.", "ceramic coating"));
  assert.ok(!mentions("Carpet cleaning", "car"));
  assert.ok(mentions("Vegan options daily", "gluten free|vegan"));
  assert.ok(mentions("Le meilleur café de Lyon", "café"));
  assert.ok(!mentions("cafés", "café"));
  assert.ok(mentions("Open 24/7 (yes, really)", "24/7"));
  assert.ok(mentions("Price: $5.00", "$5.00"));
  assert.ok(!mentions("anything", " | "));
});

test("email and phone required", () => {
  assert.equal(why(passesSite(lead(), f({ email: "required" }))), "no email found");
  assert.equal(why(passesSite(lead({ email: "hi@example-roofing.com" }), f({ email: "required" }))), "kept");
  assert.equal(why(passesSite(lead(), f({ phone: "required" }))), "no phone found");
});

test("online booking: present, none, and the unknown case", () => {
  const books = lead({ site: site({ booking: { tool: "calendly", form: null, formTool: null, builder: null } }) });
  const doesnt = lead();
  const unread = lead({ site: null, siteNote: "timed out" });
  const noSite = lead({ business: business({ website: null }), site: null });
  assert.equal(why(passesSite(books, f({ onlineBooking: "present" }))), "kept");
  assert.equal(why(passesSite(doesnt, f({ onlineBooking: "present" }))), "no online booking");
  assert.equal(why(passesSite(books, f({ onlineBooking: "none" }))), "already books online");
  assert.equal(why(passesSite(doesnt, f({ onlineBooking: "none" }))), "kept");
  assert.equal(why(passesSite(unread, f({ onlineBooking: "none" }))), "website couldn't be read");
  assert.equal(why(passesSite(noSite, f({ onlineBooking: "none" }))), "kept");
});

test("builder, site mentions and site not-mentions", () => {
  const wix = lead({ site: site({ booking: { tool: null, form: null, formTool: null, builder: "wix" } }) });
  assert.equal(why(passesSite(wix, f({ builder: ["wix", "squarespace"] }))), "kept");
  assert.equal(why(passesSite(lead(), f({ builder: ["wix"] }))), "different website builder");
  assert.equal(why(passesSite(lead(), f({ siteMentions: ["roof repair", "Testville"] }))), "kept");
  assert.equal(why(passesSite(lead(), f({ siteMentions: ["roof repair", "solar"] }))), `site doesn't mention "solar"`);
  assert.equal(why(passesSite(lead({ site: null }), f({ siteMentions: ["roof"] }))), "website couldn't be read");
  assert.equal(why(passesSite(lead({ site: null, business: business({ website: null }) }), f({ siteMentions: ["roof"] }))), "no website");
  assert.equal(why(passesSite(lead(), f({ siteNotMentions: ["franchise", "replacement"] }))), `site mentions "replacement"`);
  assert.equal(why(passesSite(lead({ site: null }), f({ siteNotMentions: ["franchise"] }))), "kept");
});
