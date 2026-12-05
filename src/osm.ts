/**
 * Finds businesses on OpenStreetMap through the Overpass API: free, no key,
 * worldwide. One query per area, one at a time, with a User-Agent naming this
 * app. When a server is busy, down or answers with an error page, it waits
 * and tries the next public server; if none answers, it waits 30 seconds and
 * goes round once more. OVERPASS_URL points it at one server.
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

const TIMEOUT_S = 180;
/** The main public server, then two other public instances listed on the OSM wiki (VK Maps, private.coffee). */
const MIRRORS = ["https://overpass-api.de/api/interpreter", "https://maps.mail.ru/osm/tools/overpass/api/interpreter", "https://overpass.private.coffee/api/interpreter"];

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
  const name = spec.nameMatches?.trim();
  // A name pattern is slow on the server, so it only runs over the area's businesses, collected first.
  const collect = name ? ["(", ...BUSINESS_KEYS.map((k) => `  nwr[${quote(k)}]${scope};`), ")->.b;"] : [];
  if (name) lines.push(`  nwr.b["name"~${quote(name)},i];`);
  return [
    `[out:json][timeout:${TIMEOUT_S}];`,
    ...(area.osmRelation ? [`area(id:${3600000000 + area.osmRelation})->.a;`] : []),
    ...collect,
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

/** Overpass's main server allows a couple of queries at a time per address: a heavy one can hold a slot for a while. */
const RETRY_WAIT_MS = 30_000;

/** A server's error page or remark, trimmed to its message. */
const shortError = (text: string) => text.replace(/<[^>]{0,200}>/g, " ").replace(/\s+/g, " ").replace(/^.*?(Error\s*:|runtime error)/i, "$1").trim().slice(0, 100);

export async function searchOsm(
  area: Area,
  spec: OsmSpec,
  opts: { fetch?: Fetch; sleep?: (ms: number) => Promise<void>; mirrors?: string[]; onRetry?: (seconds: number) => void } = {},
): Promise<Business[]> {
  if (!spec.tags.length && !spec.nameMatches?.trim()) {
    throw new UserError(`The search file has no "osm.tags" (or "osm.nameMatches"), so there's nothing to look for on OpenStreetMap.`);
  }
  const query = buildOverpassQuery(area, spec);
  const servers = opts.mirrors ?? (process.env.OVERPASS_URL ? [process.env.OVERPASS_URL] : MIRRORS);
  const wait = opts.sleep ?? realSleep;
  const problems = new Map<string, string>();
  // Every server once; if none answered, wait and go round once more.
  for (let round = 0; round < 2; round++) {
    if (round > 0) {
      opts.onRetry?.(RETRY_WAIT_MS / 1000);
      await wait(RETRY_WAIT_MS);
    }
    for (let i = 0; i < servers.length; i++) {
      if (i > 0) await wait(5000);
      const host = (() => {
        try {
          return new URL(servers[i]).hostname;
        } catch {
          return servers[i];
        }
      })();
      let res: Response;
      let body: string;
      try {
        res = await (opts.fetch ?? fetch)(servers[i], {
          method: "POST",
          headers: { "user-agent": UA, "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
          body: `data=${encodeURIComponent(query)}`,
          signal: AbortSignal.timeout((TIMEOUT_S + 30) * 1000),
        });
        body = await res.text();
      } catch {
        problems.set(host, "couldn't be reached, or stopped answering");
        continue;
      }
      if ([429, 502, 503, 504].includes(res.status)) {
        problems.set(host, res.status === 429 ? "busy (too many requests)" : `busy or down (http ${res.status})`);
        continue;
      }
      let data: { elements?: Element[]; remark?: string } | null = null;
      try {
        data = JSON.parse(body);
      } catch {
        // Overpass reports its own failures (overload, a database restarting) as an XML or HTML page, even with [out:json].
        // 400 is the query itself (a bad tag or pattern): another server would say the same.
        if (res.status === 400) throw new UserError(`OpenStreetMap's search server rejected the query: ${shortError(body)}`);
        problems.set(host, `error page ("${shortError(body)}")`);
        continue;
      }
      if (!res.ok) throw new UserError(`OpenStreetMap's search server rejected the query (${res.status}). ${String(data?.remark ?? "").slice(0, 200)}`);
      if (data?.remark && /timed out|out of memory/i.test(data.remark)) {
        throw new UserError(
          `OpenStreetMap's search ran out of time on "${area.query}". ${spec.nameMatches ? `Name patterns ("nameMatches") are the slow part: try without one, or` : "Try"} a smaller area, or split it into several places.`,
        );
      }
      if (data?.remark && /runtime error/i.test(data.remark)) {
        // Any other runtime error is the server's own trouble (a busy dispatcher, a database restarting).
        problems.set(host, `error ("${shortError(data.remark)}")`);
        continue;
      }
      return toBusinesses(data?.elements ?? [], spec);
    }
  }
  const list = [...problems].map(([host, problem]) => `${host}: ${problem}`).join("; ");
  throw new UserError(`OpenStreetMap's public search servers are busy or having trouble right now (${list}). They're shared by everyone, so this passes: wait a few minutes and run it again.`);
}
