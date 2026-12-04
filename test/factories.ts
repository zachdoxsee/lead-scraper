import type { Business } from "../src/business.ts";
import type { Lead } from "../src/lead.ts";
import type { SiteFindings } from "../src/site.ts";

export function business(over: Omit<Partial<Business>, "facts"> & { facts?: Partial<Business["facts"]> } = {}): Business {
  const { facts, ...rest } = over;
  return {
    source: "osm",
    sourceId: "node/1",
    mapsLink: "https://www.openstreetmap.org/node/1",
    website: "https://example-roofing.com",
    osm: { name: "Example Roofing", phone: null, email: null, address: "1 Main St, Testville" },
    ...rest,
    facts: { rating: null, reviews: null, operational: true, storefront: null, types: [], ...facts },
  };
}

export function site(over: Partial<SiteFindings> = {}): SiteFindings {
  return {
    url: "https://example-roofing.com/",
    name: "Example Roofing",
    description: "Roof repair in Testville.",
    emails: [],
    phones: [],
    instagram: null,
    facebook: null,
    linkedin: null,
    tiktok: null,
    booking: { tool: null, form: null, formTool: null, builder: null },
    noSolicitation: false,
    nextPages: [],
    text: "Example Roofing. Roof repair and replacement in Testville.",
    ...over,
  };
}

export function lead(over: Partial<Lead> = {}): Lead {
  return {
    business: business(),
    site: site(),
    siteNote: null,
    email: null,
    otherEmails: [],
    emailFoundOn: null,
    mailHost: null,
    phone: null,
    otherPhones: [],
    ai: null,
    ...over,
  };
}
