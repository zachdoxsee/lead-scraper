/** Shared bits for everything that talks to the network. */

export type Fetch = typeof fetch;

/** Every request says who is asking and where to read about it (Nominatim and Overpass require this). */
export const UA = "lead-scraper/1.0 (+https://github.com/zachdoxsee/lead-scraper)";

/** The token website owners can name in robots.txt to allow or block this tool. */
export const ROBOTS_TOKEN = "lead-scraper";

export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/**
 * A problem the person running the tool can fix (a typo in an area, a missing
 * key). The CLI prints the message alone, with no stack trace.
 */
export class UserError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UserError";
  }
}
