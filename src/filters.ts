/**
 * Which businesses to keep. Two passes: on what the search found (before any
 * website is read, to save time) and on what the website says.
 */
import type { Business } from "./business.ts";
import type { Filters } from "./config.ts";
import { isOwnSite } from "./crawl.ts";
import type { Lead } from "./lead.ts";

export type Verdict = { ok: true } | { ok: false; why: string };
const keep: Verdict = { ok: true };
const drop = (why: string): Verdict => ({ ok: false, why });

/** Ratings, reviews and storefront exist only for Google results; on OpenStreetMap they are skipped. */
export function passesSource(b: Business, f: Filters): Verdict {
  if (f.operationalOnly && !b.facts.operational) return drop("closed");
  // "A website" means one of its own: a Facebook, Instagram or booking-platform page doesn't count either way.
  const ownSite = !!b.website && isOwnSite(b.website);
  if (f.website === "required" && !ownSite) return drop(b.website ? "only a social or booking page" : "no website");
  if (f.website === "none" && ownSite) return drop("has a website");
  if (b.source === "google") {
    const { rating, reviews, storefront } = b.facts;
    if (f.minRating !== null && (rating === null || rating < f.minRating)) return drop("rating too low");
    if (f.maxRating !== null && rating !== null && rating > f.maxRating) return drop("rating too high");
    if (f.minReviews !== null && (reviews ?? 0) < f.minReviews) return drop("too few reviews");
    if (f.maxReviews !== null && (reviews ?? 0) > f.maxReviews) return drop("too many reviews");
    if (f.storefront === "only" && storefront === false) return drop("no storefront");
    if (f.storefront === "exclude" && storefront === true) return drop("has a storefront");
  }
  return keep;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** "ceramic coating" matches as a phrase, case-insensitive, not inside other words. "a|b" matches either. */
export function mentions(text: string, entry: string): boolean {
  return entry
    .split("|")
    .map((alt) => alt.trim())
    .filter(Boolean)
    .some((alt) => new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRe(alt).replace(/\s+/g, "\\s+")}($|[^\\p{L}\\p{N}])`, "iu").test(text));
}

export function passesSite(lead: Lead, f: Filters): Verdict {
  const site = lead.site;
  const hasSite = !!lead.business.website;
  if (f.email === "required" && !lead.email) return drop("no email found");
  if (f.phone === "required" && !lead.phone) return drop("no phone found");
  if (f.onlineBooking !== "any") {
    // No website at all: certainly no online booking. A site that couldn't be read: unknown, so not kept.
    const tool = site ? site.booking.tool : hasSite ? undefined : null;
    if (tool === undefined) return drop("website couldn't be read");
    if (f.onlineBooking === "present" && !tool) return drop("no online booking");
    if (f.onlineBooking === "none" && tool) return drop("already books online");
  }
  if (f.builder.length && !(site?.booking.builder && f.builder.includes(site.booking.builder))) return drop("different website builder");
  if (f.siteMentions.length) {
    if (!site) return drop(hasSite ? "website couldn't be read" : "no website");
    const missing = f.siteMentions.find((m) => !mentions(site.text, m));
    if (missing) return drop(`site doesn't mention "${missing}"`);
  }
  if (site) {
    const hit = f.siteNotMentions.find((m) => mentions(site.text, m));
    if (hit) return drop(`site mentions "${hit}"`);
  }
  return keep;
}
