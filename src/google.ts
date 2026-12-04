/**
 * Finds businesses with Google Places API (New), Text Search, using the
 * person's own API key (GOOGLE_MAPS_API_KEY).
 *
 * What may be kept: Google's terms allow storing a place_id and nothing else
 * from Places. So this returns, per business, its place_id, a Google Maps link
 * built from it, the website (to read, not to store), and facts used only to
 * filter (rating, reviews, open or closed, storefront). None of Google's
 * content is written to the CSV.
 *
 * Coverage: one search returns at most 60 places (3 pages of 20). To cover a
 * whole area, the area's box is searched as a rectangle, and a box that comes
 * back full is split into four and each quarter searched again, until every
 * box returns fewer than 60 or the caps stop it.
 *
 * Cost: the fields used (websiteUri, rating, userRatingCount) bill at Google's
 * "Text Search Enterprise" rate: about 1,000 free requests a month, then paid.
 * Every page is one request, counted against the per-run cap and the monthly
 * cap (src/usage.ts) BEFORE it is sent.
 */
import type { Area, BBox, Business } from "./business.ts";
import { UserError, type Fetch } from "./http.ts";
import { takeRequest } from "./usage.ts";

export const ENDPOINT = "https://places.googleapis.com/v1/places:searchText";
export const FIELD_MASK = [
  "places.id",
  "places.formattedAddress",
  "places.websiteUri",
  "places.rating",
  "places.userRatingCount",
  "places.businessStatus",
  "places.types",
  "places.pureServiceAreaBusiness",
  "nextPageToken",
].join(",");

/** Google stops a query at 60 results; a box that returns this many may hold more. */
const FULL = 60;
const PAGES = 3;
/** Never split a box smaller than this (degrees, about 500 m): a box that small that is still full is accepted. */
const MIN_SIDE = 0.005;
/** Google rejects rectangles wider than 180 degrees; start no box wider than this. */
const MAX_START_WIDTH = 90;

type RawPlace = {
  id: string;
  formattedAddress?: string;
  websiteUri?: string;
  rating?: number;
  userRatingCount?: number;
  businessStatus?: string;
  types?: string[];
  pureServiceAreaBusiness?: boolean;
};

export const mapsLink = (placeId: string) => `https://www.google.com/maps/place/?q=place_id:${encodeURIComponent(placeId)}`;

export function toBusiness(p: RawPlace): Business {
  return {
    source: "google",
    sourceId: p.id,
    mapsLink: mapsLink(p.id),
    website: p.websiteUri ?? null,
    facts: {
      rating: p.rating ?? null,
      reviews: p.userRatingCount ?? null,
      operational: (p.businessStatus ?? "OPERATIONAL") === "OPERATIONAL",
      storefront: !p.pureServiceAreaBusiness,
      types: p.types ?? [],
    },
  };
}

/** A Google error as one plain sentence about what to fix. */
export function googleError(status: number, body: unknown): UserError {
  const err = (body as { error?: { status?: string; message?: string; details?: { reason?: string }[] } } | null)?.error;
  const reasons = (err?.details ?? []).map((d) => d.reason).filter(Boolean) as string[];
  const msg = err?.message ?? "";
  const has = (r: string) => reasons.includes(r) || msg.includes(r);
  if (has("API_KEY_INVALID") || /api key not valid/i.test(msg)) return new UserError("Google says the API key isn't valid. Check GOOGLE_MAPS_API_KEY in the .env file (no quotes or spaces).");
  if (has("SERVICE_DISABLED") || /has not been used in project|is disabled/i.test(msg)) return new UserError('The "Places API (New)" isn\'t turned on for this key\'s Google Cloud project. Turn it on in Google Cloud Console → APIs & Services → Library, wait a minute, and try again.');
  if (has("BILLING_DISABLED") || /billing/i.test(msg)) return new UserError("Google needs billing turned on for this project, even for the free monthly allowance. Add a billing account in Google Cloud Console → Billing.");
  if (has("API_KEY_SERVICE_BLOCKED") || has("API_KEY_HTTP_REFERRER_BLOCKED") || has("API_KEY_IP_ADDRESS_BLOCKED")) return new UserError('This API key is restricted so it can\'t call the Places API (New). In Google Cloud Console → Credentials, edit the key and allow "Places API (New)".');
  if (status === 429 || err?.status === "RESOURCE_EXHAUSTED") return new UserError("Google's quota for this key is used up for now (the daily limit, or too many requests a minute). Wait and try again, or raise the quota in Google Cloud Console.");
  return new UserError(`Google Places answered ${status}${err?.status ? ` ${err.status}` : ""}: ${msg.slice(0, 200) || "no details"}`);
}

const areaOf = (b: BBox) => Math.max(0, b.north - b.south) * Math.max(0, b.east - b.west);

export function quarters(b: BBox): BBox[] {
  const midLat = (b.south + b.north) / 2;
  const midLon = (b.west + b.east) / 2;
  return [
    { south: b.south, west: b.west, north: midLat, east: midLon },
    { south: b.south, west: midLon, north: midLat, east: b.east },
    { south: midLat, west: b.west, north: b.north, east: midLon },
    { south: midLat, west: midLon, north: b.north, east: b.east },
  ];
}

/** Boxes wider than Google allows are cut into strips first. */
export function startBoxes(b: BBox): BBox[] {
  const width = b.east - b.west;
  if (width <= MAX_START_WIDTH) return [b];
  const n = Math.ceil(width / MAX_START_WIDTH);
  const step = width / n;
  return Array.from({ length: n }, (_, i) => ({ ...b, west: b.west + i * step, east: i === n - 1 ? b.east : b.west + (i + 1) * step }));
}

export type GoogleProgress = { requests: number; found: number; boxesLeft: number };
export type GoogleResult = {
  businesses: Business[];
  requests: number;
  coveredShare: number;
  stoppedBy: null | "run cap" | "monthly cap" | "enough businesses" | "error";
  /** When Google failed partway through: what to fix. The businesses already found are kept. */
  problem: string | null;
};

export async function searchGoogle(
  area: Area,
  what: string,
  opts: {
    key: string;
    perRunCap: number;
    monthlyCap: number;
    usagePath: string;
    storefront: "only" | "exclude" | "any";
    /** Stop once this many different businesses are found (that pass `counts`, when given). */
    enough?: number;
    counts?: (b: Business) => boolean;
    fetch?: Fetch;
    now?: () => Date;
    onProgress?: (p: GoogleProgress) => void;
  },
): Promise<GoogleResult> {
  const fetchImpl = opts.fetch ?? fetch;
  const found = new Map<string, Business>();
  const stack = startBoxes(area.bbox).reverse();
  const total = areaOf(area.bbox) || 1;
  let covered = 0;
  let requests = 0;
  let stoppedBy: GoogleResult["stoppedBy"] = null;
  let problem: string | null = null;
  let counted = 0;

  const page = async (box: BBox, pageToken?: string): Promise<{ places: RawPlace[]; next: string | null } | null> => {
    if (requests >= opts.perRunCap) {
      stoppedBy = "run cap";
      return null;
    }
    if (!takeRequest(opts.usagePath, opts.monthlyCap, opts.now?.())) {
      stoppedBy = "monthly cap";
      return null;
    }
    requests++;
    let res: Response;
    try {
      res = await fetchImpl(ENDPOINT, {
        method: "POST",
        headers: { "content-type": "application/json", "X-Goog-Api-Key": opts.key, "X-Goog-FieldMask": FIELD_MASK },
        body: JSON.stringify({
          textQuery: what,
          pageSize: 20,
          locationRestriction: { rectangle: { low: { latitude: box.south, longitude: box.west }, high: { latitude: box.north, longitude: box.east } } },
          includePureServiceAreaBusinesses: opts.storefront !== "only",
          ...(pageToken ? { pageToken } : {}),
        }),
        signal: AbortSignal.timeout(30_000),
      });
    } catch {
      throw new UserError("Couldn't reach Google Places, or it didn't answer. Check the internet connection and try again.");
    }
    const body = (await res.json().catch(() => null)) as { places?: RawPlace[]; nextPageToken?: string } | null;
    if (!res.ok) throw googleError(res.status, body);
    return { places: body?.places ?? [], next: body?.nextPageToken || null };
  };

  outer: while (stack.length) {
    const box = stack.pop()!;
    let count = 0;
    let token: string | undefined;
    let more = false;
    for (let i = 0; i < PAGES; i++) {
      let got: Awaited<ReturnType<typeof page>>;
      try {
        got = await page(box, token);
      } catch (err) {
        // A failure on the first request means a setup problem: say so. Later, keep what was found.
        if (!(err instanceof UserError) || !found.size) throw err;
        stoppedBy = "error";
        problem = err.message;
        break outer;
      }
      if (!got) break outer;
      for (const p of got.places) {
        count++;
        if (found.has(p.id)) continue;
        const b = toBusiness(p);
        found.set(p.id, b);
        if (!opts.counts || opts.counts(b)) counted++;
      }
      opts.onProgress?.({ requests, found: found.size, boxesLeft: stack.length });
      if (opts.enough && counted >= opts.enough) {
        stoppedBy = "enough businesses";
        break outer;
      }
      token = got.next ?? undefined;
      more = !!token;
      if (!token) break;
    }
    const full = count >= FULL || more;
    if (full && box.north - box.south > MIN_SIDE * 2 && box.east - box.west > MIN_SIDE * 2) {
      stack.push(...quarters(box).reverse());
    } else {
      covered += areaOf(box);
    }
  }
  return { businesses: [...found.values()], requests, coveredShare: stoppedBy ? Math.min(1, covered / total) : 1, stoppedBy, problem };
}
