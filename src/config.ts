/**
 * The search file (searches/<name>.json): what to look for, where, and which
 * businesses to keep. Claude writes it from a plain-English request; people
 * can edit it too, so every problem is reported in plain words, all at once.
 */
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { UserError } from "./http.ts";
import type { OsmSpec } from "./osm.ts";

export type Filters = {
  minRating: number | null;
  maxRating: number | null;
  minReviews: number | null;
  maxReviews: number | null;
  /** Skip businesses marked closed. */
  operationalOnly: boolean;
  /** Google only: "only" = a place customers visit, "exclude" = service-area businesses only. */
  storefront: "only" | "exclude" | "any";
  website: "required" | "none" | "any";
  email: "required" | "any";
  phone: "required" | "any";
  /** An online booking tool on the site (Calendly, Square, OpenTable...). */
  onlineBooking: "present" | "none" | "any";
  /** Website builders to keep ("wix", "squarespace", "wordpress"...); empty keeps all. */
  builder: string[];
  /** Every entry must appear on the site; "a|b" in one entry means either. */
  siteMentions: string[];
  /** No entry may appear on the site. */
  siteNotMentions: string[];
};

export type Search = {
  name: string;
  /** The business type in words, for Google ("roofing contractor"). */
  what: string;
  osm: OsmSpec;
  where: string[];
  source: "auto" | "osm" | "google";
  filters: Filters;
  ai: { question: string; keep: "yes" | "no" | "any" } | null;
  limits: { maxGoogleRequests: number; maxBusinesses: number; maxAiChecks: number };
};

export const DEFAULT_FILTERS: Filters = {
  minRating: null,
  maxRating: null,
  minReviews: null,
  maxReviews: null,
  operationalOnly: true,
  storefront: "any",
  website: "any",
  email: "any",
  phone: "any",
  onlineBooking: "any",
  builder: [],
  siteMentions: [],
  siteNotMentions: [],
};
export const DEFAULT_LIMITS = { maxGoogleRequests: 100, maxBusinesses: 300, maxAiChecks: 200 };

const TOP = ["name", "what", "osm", "where", "source", "filters", "ai", "limits", "$schema", "notes"];
const BUILDERS = ["wordpress", "squarespace", "wix", "webflow", "duda", "square_online", "weebly", "godaddy", "shopify"];

/** Checks a parsed search file; throws one UserError listing every problem. */
export function parseSearch(raw: unknown, fallbackName = "search"): Search {
  const problems: string[] = [];
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new UserError("The search file must be a JSON object, like the ones in searches/.");
  const r = raw as Record<string, unknown>;
  for (const k of Object.keys(r)) if (!TOP.includes(k)) problems.push(`Unknown field "${k}". Allowed: ${TOP.filter((t) => !t.startsWith("$")).join(", ")}.`);

  const str = (v: unknown, field: string, required: boolean): string => {
    if (v === undefined || v === null || v === "") {
      if (required) problems.push(`"${field}" is missing.`);
      return "";
    }
    if (typeof v !== "string") {
      problems.push(`"${field}" must be text.`);
      return "";
    }
    return v.trim();
  };
  const list = (v: unknown, field: string): string[] => {
    if (v === undefined || v === null) return [];
    if (typeof v === "string") return [v];
    if (!Array.isArray(v) || v.some((x) => typeof x !== "string")) {
      problems.push(`"${field}" must be a list of text, like ["a", "b"].`);
      return [];
    }
    return (v as string[]).map((x) => x.trim()).filter(Boolean);
  };
  const oneOf = <T extends string>(v: unknown, field: string, allowed: readonly T[], dflt: T): T => {
    if (v === undefined || v === null) return dflt;
    if (typeof v === "string" && (allowed as readonly string[]).includes(v)) return v as T;
    problems.push(`"${field}" must be one of: ${allowed.map((a) => `"${a}"`).join(", ")}.`);
    return dflt;
  };
  const num = (v: unknown, field: string, min: number, max: number): number | null => {
    if (v === undefined || v === null) return null;
    if (typeof v !== "number" || !Number.isFinite(v) || v < min || v > max) {
      problems.push(`"${field}" must be a number from ${min} to ${max}.`);
      return null;
    }
    return v;
  };

  const int = (v: unknown, field: string, min: number, max: number): number | null => {
    const n = num(v, field, min, max);
    if (n !== null && !Number.isInteger(n)) {
      problems.push(`"${field}" must be a whole number.`);
      return null;
    }
    return n;
  };

  const name = (str(r.name, "name", false) || fallbackName).replace(/[^\w.-]+/g, "-").replace(/^-+|-+$/g, "") || "search";
  const what = str(r.what, "what", true);
  const where = list(r.where, "where");
  if (!where.length) problems.push(`"where" is empty: add at least one place, like ["Austin, TX"].`);
  const source = oneOf(r.source, "source", ["auto", "osm", "google"] as const, "auto");

  const o = (r.osm ?? {}) as Record<string, unknown>;
  if (r.osm !== undefined && (typeof r.osm !== "object" || Array.isArray(r.osm))) problems.push(`"osm" must be an object like { "tags": ["craft=roofer"] }.`);
  const osm: OsmSpec = { tags: list(o.tags, "osm.tags"), nameMatches: str(o.nameMatches, "osm.nameMatches", false) || undefined };
  for (const k of Object.keys(o)) if (!["tags", "nameMatches"].includes(k)) problems.push(`Unknown field "osm.${k}". Allowed: tags, nameMatches.`);
  if (source === "osm" && !osm.tags.length && !osm.nameMatches) problems.push(`"source" is "osm" but "osm.tags" is empty: add the OpenStreetMap tags for this kind of business, like ["craft=roofer"].`);

  const f = (r.filters ?? {}) as Record<string, unknown>;
  if (r.filters !== undefined && (typeof r.filters !== "object" || Array.isArray(r.filters))) problems.push(`"filters" must be an object.`);
  for (const k of Object.keys(f)) if (!(k in DEFAULT_FILTERS)) problems.push(`Unknown filter "${k}". Allowed: ${Object.keys(DEFAULT_FILTERS).join(", ")}.`);
  const filters: Filters = {
    minRating: num(f.minRating, "filters.minRating", 0, 5),
    maxRating: num(f.maxRating, "filters.maxRating", 0, 5),
    minReviews: int(f.minReviews, "filters.minReviews", 0, 10_000_000),
    maxReviews: int(f.maxReviews, "filters.maxReviews", 0, 10_000_000),
    operationalOnly: f.operationalOnly === undefined ? true : f.operationalOnly === true,
    storefront: oneOf(f.storefront, "filters.storefront", ["only", "exclude", "any"] as const, "any"),
    website: oneOf(f.website, "filters.website", ["required", "none", "any"] as const, "any"),
    email: oneOf(f.email, "filters.email", ["required", "any"] as const, "any"),
    phone: oneOf(f.phone, "filters.phone", ["required", "any"] as const, "any"),
    onlineBooking: oneOf(f.onlineBooking, "filters.onlineBooking", ["present", "none", "any"] as const, "any"),
    builder: list(f.builder, "filters.builder").map((b) => b.toLowerCase()),
    siteMentions: list(f.siteMentions, "filters.siteMentions"),
    siteNotMentions: list(f.siteNotMentions, "filters.siteNotMentions"),
  };
  for (const b of filters.builder) if (!BUILDERS.includes(b)) problems.push(`"filters.builder" has "${b}". Known builders: ${BUILDERS.join(", ")}.`);
  if (f.operationalOnly !== undefined && typeof f.operationalOnly !== "boolean") problems.push(`"filters.operationalOnly" must be true or false.`);
  if (filters.minRating !== null && filters.maxRating !== null && filters.minRating > filters.maxRating) problems.push(`"filters.minRating" is higher than "filters.maxRating".`);
  if (filters.minReviews !== null && filters.maxReviews !== null && filters.minReviews > filters.maxReviews) problems.push(`"filters.minReviews" is higher than "filters.maxReviews".`);
  if (filters.website === "none" && (filters.email === "required" || filters.onlineBooking === "present" || filters.siteMentions.length || filters.builder.length || (r.ai !== undefined && r.ai !== null))) {
    problems.push(`"filters.website" is "none", but other parts need a website (email required, online booking, site mentions, a website builder, or the AI question, which reads the site).`);
  }

  let ai: Search["ai"] = null;
  if (r.ai !== undefined && r.ai !== null) {
    if (typeof r.ai !== "object" || Array.isArray(r.ai)) problems.push(`"ai" must be an object like { "question": "Do they ...?" }.`);
    const a = (typeof r.ai === "object" && !Array.isArray(r.ai) ? r.ai : {}) as Record<string, unknown>;
    for (const k of Object.keys(a)) if (!["question", "keep"].includes(k)) problems.push(`Unknown field "ai.${k}". Allowed: question, keep.`);
    const question = str(a.question, "ai.question", true);
    const keep = oneOf(a.keep, "ai.keep", ["yes", "no", "any"] as const, "yes");
    if (question) ai = { question, keep };
  }

  const l = (r.limits ?? {}) as Record<string, unknown>;
  for (const k of Object.keys(l)) if (!(k in DEFAULT_LIMITS)) problems.push(`Unknown limit "${k}". Allowed: ${Object.keys(DEFAULT_LIMITS).join(", ")}.`);
  const limits = {
    maxGoogleRequests: int(l.maxGoogleRequests, "limits.maxGoogleRequests", 1, 5000) ?? DEFAULT_LIMITS.maxGoogleRequests,
    maxBusinesses: int(l.maxBusinesses, "limits.maxBusinesses", 1, 100_000) ?? DEFAULT_LIMITS.maxBusinesses,
    maxAiChecks: int(l.maxAiChecks, "limits.maxAiChecks", 0, 100_000) ?? DEFAULT_LIMITS.maxAiChecks,
  };

  if (problems.length) throw new UserError(`The search file has ${problems.length === 1 ? "a problem" : `${problems.length} problems`}:\n${problems.map((p) => `  - ${p}`).join("\n")}`);
  return { name, what, osm, where, source, filters, ai, limits };
}

export function loadSearch(path: string): Search {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    throw new UserError(`Couldn't open the search file "${path}".`);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    throw new UserError(`The search file "${path}" isn't valid JSON: ${(e as Error).message}`);
  }
  return parseSearch(raw, basename(path).replace(/\.json$/i, ""));
}
