/**
 * Turns "Austin, TX" into a map box, using OpenStreetMap's Nominatim, free and
 * without a key. Its usage policy is followed to the letter:
 * https://operations.osmfoundation.org/policies/nominatim/
 *   - at most one request a second (enforced here, across the whole run);
 *   - a User-Agent that names this app;
 *   - results cached locally (.cache/geocode.json), so an area is looked up
 *     once, not on every run;
 *   - only a handful of lookups per run (one per area in the search file).
 * NOMINATIM_URL points it at another Nominatim server.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { Area } from "./business.ts";
import { UA, UserError, sleep as realSleep, type Fetch } from "./http.ts";

type Result = {
  display_name: string;
  boundingbox: [string, string, string, string];
  osm_type?: string;
  osm_id?: number;
  importance?: number;
  /** Nominatim's size class: 8 a state, 12 a county, 16 a city, 20+ a neighbourhood. */
  place_rank?: number;
  address?: { country_code?: string };
};

const MIN_GAP_MS = 1100;
/** A village found as a single point gets a tiny box: grow it to about 5 km either side. */
const MIN_HALF_SIDE = 0.05;
let lastRequest = 0;

const keyOf = (q: string) => q.trim().toLowerCase().replace(/\s+/g, " ");

function readCache(path: string): Record<string, Area> {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as Record<string, Area>;
  } catch {
    return {};
  }
}

export function toArea(query: string, r: Result): Area {
  const [s, n, w, e] = r.boundingbox.map(Number);
  const grow = (lo: number, hi: number, limit: number): [number, number] => {
    if ((hi - lo) / 2 >= MIN_HALF_SIDE) return [lo, hi];
    const mid = (lo + hi) / 2;
    const half = Math.max((hi - lo) / 2, MIN_HALF_SIDE);
    return [Math.max(-limit, mid - half), Math.min(limit, mid + half)];
  };
  const [south, north] = grow(s, n, 90);
  const [west, east] = grow(w, e, 180);
  return {
    query,
    label: r.display_name,
    country: r.address?.country_code?.toUpperCase() ?? null,
    bbox: { south, west, north, east },
    osmRelation: r.osm_type === "relation" && typeof r.osm_id === "number" ? r.osm_id : null,
  };
}

type Box = { s: number; n: number; w: number; e: number };
const boxOf = (r: Result): Box => {
  const [s, n, w, e] = r.boundingbox.map(Number);
  return { s, n, w, e };
};
const inside = (lat: number, lon: number, b: Box) => lat >= b.s && lat <= b.n && lon >= b.w && lon <= b.e;
/**
 * The same place found twice (a city's centre point and its boundary): about
 * the same size class, and one's middle inside the other's box. A town inside
 * a county or state of the same name ("Durham", "New York") is two places.
 */
const samePlace = (a: Result, b: Result) => {
  if (a.place_rank != null && b.place_rank != null && Math.abs(a.place_rank - b.place_rank) > 2) return false;
  const [ba, bb] = [boxOf(a), boxOf(b)];
  return inside((ba.s + ba.n) / 2, (ba.w + ba.e) / 2, bb) || inside((bb.s + bb.n) / 2, (bb.w + bb.e) / 2, ba);
};

/** The results about as well known as the top one, grouped into distinct places. */
function places(results: Result[]): Result[][] {
  const top = results[0]?.importance ?? 0;
  const close = top > 0 ? results.filter((r) => (r.importance ?? 0) >= top * 0.9) : results.slice(0, 1);
  const groups: Result[][] = [];
  for (const r of close) {
    const g = groups.find((x) => samePlace(x[0], r));
    if (g) g.push(r);
    else groups.push([r]);
  }
  return groups;
}

/**
 * Two different places that are both about as well known as each other
 * ("Springfield") need the person to say which. A clear favourite ("Paris"),
 * or one place found twice (a centre point and a boundary), doesn't.
 */
export function ambiguous(results: Result[]): Result[] | null {
  if (results.length < 2) return null;
  const groups = places(results);
  return groups.length >= 2 ? groups.map((g) => g[0]).slice(0, 5) : null;
}

/** The result to use: within the top place, a boundary beats a point, so the search follows the real border. */
export function best(results: Result[]): Result {
  const group = places(results)[0] ?? [results[0]];
  return group.find((r) => r.osm_type === "relation") ?? group[0];
}

const regionOf = (displayName: string): string => {
  const parts = displayName.split(",").map((p) => p.trim()).filter((p) => p && !/\d/.test(p));
  return parts.length >= 3 ? `${parts[0]}, ${parts[parts.length - 2]}` : parts.join(", ");
};

export async function geocode(
  query: string,
  opts: { fetch?: Fetch; cachePath?: string; sleep?: (ms: number) => Promise<void>; now?: () => number; baseUrl?: string } = {},
): Promise<Area> {
  const cachePath = opts.cachePath ?? ".cache/geocode.json";
  const cache = readCache(cachePath);
  const key = keyOf(query);
  if (cache[key]) return { ...cache[key], query };

  const now = opts.now ?? Date.now;
  const wait = MIN_GAP_MS - (now() - lastRequest);
  if (lastRequest && wait > 0) await (opts.sleep ?? realSleep)(wait);
  lastRequest = now();

  const base = (opts.baseUrl || process.env.NOMINATIM_URL || "https://nominatim.openstreetmap.org").replace(/\/+$/, "");
  const url = `${base}/search?${new URLSearchParams({ q: query, format: "jsonv2", limit: "5", addressdetails: "1" })}`;
  let res: Response;
  try {
    res = await (opts.fetch ?? fetch)(url, { headers: { "user-agent": UA, accept: "application/json", "accept-language": "en" }, signal: AbortSignal.timeout(30_000) });
  } catch {
    throw new UserError(`Couldn't reach the map service to look up "${query}". Check the internet connection and try again.`);
  }
  if (res.status === 429 || res.status === 403) throw new UserError(`The free map service (Nominatim) is asking us to slow down. Wait a few minutes and run it again.`);
  if (!res.ok) throw new UserError(`The map service answered ${res.status} when looking up "${query}". Try again in a minute.`);
  let results: Result[];
  try {
    results = JSON.parse(await res.text()) as Result[];
  } catch {
    throw new UserError(`The map service sent back something unexpected when looking up "${query}". Try again in a minute.`);
  }
  if (!Array.isArray(results) || !results.length) {
    throw new UserError(`Couldn't find a place called "${query}". Check the spelling, or add the state or country (like "${query}, USA").`);
  }
  const many = ambiguous(results);
  if (many) {
    throw new UserError(
      `"${query}" could mean several places:\n${many.map((r) => `  - ${r.display_name}`).join("\n")}\nSay which in "where", like "${regionOf(many[0].display_name)}".`,
    );
  }
  const area = toArea(query, best(results));
  try {
    mkdirSync(dirname(cachePath), { recursive: true });
    writeFileSync(cachePath, JSON.stringify({ ...cache, [key]: area }, null, 2));
  } catch {
    // A read-only folder only costs a repeat lookup next time.
  }
  return area;
}

/** For tests: forget when the last request was made. */
export function resetRateLimit(): void {
  lastRequest = 0;
}
