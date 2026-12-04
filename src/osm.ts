/**
 * Finds businesses on OpenStreetMap through the Overpass API: free, no key,
 * worldwide. One query per area, one at a time, with a User-Agent naming this
 * app. On "too busy" (429) or a server timeout (504) it waits and tries the
 * next public server once. OVERPASS_URL points it at a single server instead.
 *
 * OSM data is © OpenStreetMap contributors, under the ODbL: it may be kept
 * and shared with that credit, which every OSM row in the CSV carries.
 */
import type { Area, Business } from "./business.ts";
import { UA, UserError, sleep as realSleep, type Fetch } from "./http.ts";

export type OsmSpec = {
  /** Each entry is one kind of business: "craft=roofer", "shop" (any value), "cuisine~pizza" (pattern), or several joined by "&". */
  tags: string[];
  /** Also match businesses whose name contains this (case-insensitive), for types OSM tags poorly. */
  nameMatches?: string;
};

const MIRRORS = ["https://overpass-api.de/api/interpreter", "https://overpass.private.coffee/api/interpreter"];

/** Keys that mark a thing as a business, used to keep a name match from finding streets and parks. */
const BUSINESS_KEYS = ["shop", "craft", "office", "amenity", "healthcare", "tourism", "leisure", "club"];

const quote = (s: string) => `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;

type Condition = { key: string; op: "has" | "=" | "!=" | "~"; value: string };

/** "craft=roofer&roof:service=yes" → two conditions. */
export function parseConditions(spec: string): Condition[] {
  return spec
    .split("&")
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const m = /^([^=~!]+?)\s*(!=|=|~)\s*(.+)$/.exec(part);
      return m ? { key: m[1].trim(), op: m[2] as Condition["op"], value: m[3].trim() } : { key: part, op: "has" as const, value: "" };
    });
}

/** The Overpass filter for one tags entry: `["craft"="roofer"]["roof:service"="yes"]`. */
export function tagFilter(spec: string): string {
  return parseConditions(spec)
    .map((c) => (c.op === "has" ? `[${quote(c.key)}]` : c.op === "~" ? `[${quote(c.key)}~${quote(c.value)},i]` : `[${quote(c.key)}${c.op}${quote(c.value)}]`))
    .join("");
}

function matches(tags: Record<string, string>, spec: string): boolean {
  return parseConditions(spec).every((c) => {
    const v = tags[c.key];
    if (c.op === "has") return v !== undefined;
    if (c.op === "=") return v === c.value;
    if (c.op === "!=") return v !== c.value;
    try {
      return v !== undefined && new RegExp(c.value, "i").test(v);
    } catch {
      return v !== undefined;
    }
  });
}

export function buildOverpassQuery(area: Area, spec: OsmSpec): string {
  const scope = area.osmRelation ? "(area.a)" : `(${area.bbox.south},${area.bbox.west},${area.bbox.north},${area.bbox.east})`;
  const lines: string[] = [];
  for (const t of spec.tags) lines.push(`  nwr${tagFilter(t)}${scope};`);
  if (spec.nameMatches?.trim()) {
    for (const k of BUSINESS_KEYS) lines.push(`  nwr[${quote(k)}]["name"~${quote(spec.nameMatches.trim())},i]${scope};`);
  }
  return [
    "[out:json][timeout:120];",
    ...(area.osmRelation ? [`area(id:${3600000000 + area.osmRelation})->.a;`] : []),
    "(",
    ...lines,
    ");",
    "out center tags;",
  ].join("\n");
}

type Element = { type: "node" | "way" | "relation"; id: number; tags?: Record<string, string> };

export function toBusinesses(elements: Element[], spec: OsmSpec): Business[] {
  const out: Business[] = [];
  const seen = new Set<string>();
  for (const el of elements) {
    const t = el.tags ?? {};
    const name = t.name ?? t.brand ?? t.operator;
    if (!name) continue;
    const id = `${el.type}/${el.id}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const street = [t["addr:housenumber"], t["addr:street"]].filter(Boolean).join(" ");
    const address = [street, t["addr:city"], t["addr:state"], t["addr:postcode"]].filter(Boolean).join(", ") || null;
    const matched = spec.tags.filter((entry) => matches(t, entry));
    out.push({
      source: "osm",
      sourceId: id,
      mapsLink: `https://www.openstreetmap.org/${id}`,
      website: t.website ?? t["contact:website"] ?? t.url ?? null,
      osm: { name, phone: t.phone ?? t["contact:phone"] ?? null, email: t.email ?? t["contact:email"] ?? null, address },
      facts: { rating: null, reviews: null, operational: true, storefront: null, types: matched },
    });
  }
  return out;
}

export async function searchOsm(
  area: Area,
  spec: OsmSpec,
  opts: { fetch?: Fetch; sleep?: (ms: number) => Promise<void>; mirrors?: string[] } = {},
): Promise<Business[]> {
  if (!spec.tags.length && !spec.nameMatches?.trim()) {
    throw new UserError(`The search file has no "osm.tags" (or "osm.nameMatches"), so there's nothing to look for on OpenStreetMap.`);
  }
  const query = buildOverpassQuery(area, spec);
  const servers = opts.mirrors ?? (process.env.OVERPASS_URL ? [process.env.OVERPASS_URL] : MIRRORS);
  let lastProblem = "";
  for (let i = 0; i < Math.min(servers.length, 2); i++) {
    if (i > 0) await (opts.sleep ?? realSleep)(5000);
    let res: Response;
    try {
      res = await (opts.fetch ?? fetch)(servers[i], {
        method: "POST",
        headers: { "user-agent": UA, "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
        body: `data=${encodeURIComponent(query)}`,
      });
    } catch {
      lastProblem = "couldn't be reached";
      continue;
    }
    if (res.status === 429 || res.status === 504 || res.status === 503) {
      lastProblem = res.status === 429 ? "is busy (too many requests)" : "timed out";
      continue;
    }
    if (!res.ok) {
      const body = (await res.text()).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").slice(0, 200);
      throw new UserError(`OpenStreetMap's search server rejected the query (${res.status}). ${body}`);
    }
    const data = (await res.json()) as { elements?: Element[]; remark?: string };
    if (data.remark && /runtime error|timed out|out of memory/i.test(data.remark)) {
      throw new UserError(`OpenStreetMap's search ran out of time on "${area.query}". Try a smaller area, or fewer tags.`);
    }
    return toBusinesses(data.elements ?? [], spec);
  }
  throw new UserError(`OpenStreetMap's search server ${lastProblem}. Wait a few minutes and run it again.`);
}
