/**
 * A stand-in for Google Places API (New) Text Search that behaves the way
 * Google's reference describes it (checked 2026-12-05):
 *   - POST https://places.googleapis.com/v1/places:searchText
 *   - X-Goog-Api-Key and X-Goog-FieldMask headers; no mask is an error
 *   - pageSize 1..20 (default 20); at most 60 results across all pages
 *   - nextPageToken, and a pageToken request must repeat every other parameter
 *   - locationRestriction.rectangle {low, high}: results inside it only
 * Errors use Google's standard error body (google.rpc.Status with ErrorInfo).
 * Every business here is made up.
 */
import { createHash } from "node:crypto";
import type { Fetch } from "../src/http.ts";

export type FakePlace = { id: string; lat: number; lng: number; websiteUri?: string; rating?: number; userRatingCount?: number; businessStatus?: string; pureServiceAreaBusiness?: boolean; types?: string[] };

export const googleErrorBody = (code: number, status: string, message: string, reason?: string) => ({
  error: { code, message, status, details: reason ? [{ "@type": "type.googleapis.com/google.rpc.ErrorInfo", reason, domain: "googleapis.com", metadata: { service: "places.googleapis.com" } }] : [] },
});

export function fakePlaces(places: FakePlace[], o: { key?: string; failWith?: { status: number; body: unknown }; failAfter?: number } = {}): Fetch & { requests: { headers: Record<string, string>; body: Record<string, unknown> }[] } {
  const requests: { headers: Record<string, string>; body: Record<string, unknown> }[] = [];
  const tokens = new Map<string, { params: string; offset: number }>();
  const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const f = (async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url) !== "https://places.googleapis.com/v1/places:searchText" || init?.method !== "POST") throw new TypeError("fetch failed");
    const headers = Object.fromEntries(Object.entries((init.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v]));
    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    requests.push({ headers, body });
    if (o.failWith && requests.length > (o.failAfter ?? 0)) return reply(o.failWith.status, o.failWith.body);
    if (headers["x-goog-api-key"] !== (o.key ?? "test-key")) return reply(400, googleErrorBody(400, "INVALID_ARGUMENT", "API key not valid. Please pass a valid API key.", "API_KEY_INVALID"));
    if (!headers["x-goog-fieldmask"]) return reply(400, googleErrorBody(400, "INVALID_ARGUMENT", "FieldMask is a required parameter."));
    const { pageToken, pageSize, maxResultCount, ...rest } = body as { pageToken?: string; pageSize?: number; maxResultCount?: number; [k: string]: unknown };
    void maxResultCount;
    const params = createHash("sha1").update(JSON.stringify(rest)).digest("hex");
    let offset = 0;
    if (pageToken) {
      const t = tokens.get(pageToken);
      if (!t || t.params !== params) return reply(400, googleErrorBody(400, "INVALID_ARGUMENT", "Request parameters don't match the page token's request."));
      offset = t.offset;
    }
    const size = Math.min(20, Math.max(1, Number(pageSize) || 20));
    const rect = (rest.locationRestriction as { rectangle?: { low: { latitude: number; longitude: number }; high: { latitude: number; longitude: number } } } | undefined)?.rectangle;
    const inside = places
      .filter((p) => !rect || (p.lat >= rect.low.latitude && p.lat < rect.high.latitude && p.lng >= rect.low.longitude && p.lng < rect.high.longitude))
      .filter((p) => rest.includePureServiceAreaBusinesses === true || !p.pureServiceAreaBusiness)
      .slice(0, 60);
    const pageOf = inside.slice(offset, offset + size);
    let nextPageToken: string | undefined;
    if (offset + size < inside.length) {
      nextPageToken = `tok-${tokens.size + 1}`;
      tokens.set(nextPageToken, { params, offset: offset + size });
    }
    return reply(200, { places: pageOf.map(({ lat, lng, ...p }) => (void lat, void lng, { formattedAddress: "1 Made Up St", types: ["roofing_contractor"], ...p })), ...(nextPageToken ? { nextPageToken } : {}) });
  }) as Fetch & { requests: typeof requests };
  f.requests = requests;
  return f;
}

/** n made-up places spread evenly over a box. */
export function spread(n: number, box: { south: number; west: number; north: number; east: number }, extra: Partial<FakePlace> = {}): FakePlace[] {
  const side = Math.ceil(Math.sqrt(n));
  return Array.from({ length: n }, (_, i) => ({
    id: `fake-place-${i + 1}`,
    lat: box.south + ((Math.floor(i / side) + 0.5) / side) * (box.north - box.south),
    lng: box.west + (((i % side) + 0.5) / side) * (box.east - box.west),
    websiteUri: `https://business-${i + 1}.example`,
    rating: 4.5,
    userRatingCount: 10 + i,
    businessStatus: "OPERATIONAL",
    ...extra,
  }));
}
