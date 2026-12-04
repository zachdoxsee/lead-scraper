import type { Fetch } from "../src/http.ts";

type Handler = (req: { url: string; init: RequestInit | undefined }) => Response | Promise<Response>;

/**
 * A fetch that answers from a table. Keys are full URLs, or prefixes ending
 * in "*". Unknown URLs fail like an unreachable host. `calls` records every
 * request in order.
 */
export function fakeFetch(routes: Record<string, Handler | Response | string>): Fetch & { calls: { url: string; init: RequestInit | undefined }[] } {
  const calls: { url: string; init: RequestInit | undefined }[] = [];
  const f = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    calls.push({ url, init });
    const key = url in routes ? url : Object.keys(routes).find((k) => k.endsWith("*") && url.startsWith(k.slice(0, -1)));
    if (!key) throw new TypeError("fetch failed");
    const r = routes[key];
    if (typeof r === "string") return html(r);
    if (r instanceof Response) {
      // A fresh copy per call, so a test can fetch the same canned answer twice.
      const empty = r.status === 204 || (r.status >= 300 && r.status < 400);
      return new Response(empty ? null : await r.clone().arrayBuffer(), { status: r.status, headers: r.headers });
    }
    return r({ url, init });
  }) as Fetch & { calls: typeof calls };
  f.calls = calls;
  return f;
}

export const html = (body: string, status = 200) => new Response(body, { status, headers: { "content-type": "text/html; charset=utf-8" } });
export const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
export const text = (body: string, status = 200) => new Response(body, { status, headers: { "content-type": "text/plain" } });
export const redirect = (to: string, status = 301) => new Response(null, { status, headers: { location: to } });
