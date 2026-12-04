import type { Business } from "./business.ts";
import type { MailHost } from "./mx.ts";
import type { SiteFindings } from "./site.ts";

export type AiAnswer = { answer: "yes" | "no" | "unsure"; reason: string };

/** A business after its website was read: everything the CSV needs. */
export type Lead = {
  business: Business;
  /** What its own site says; null when it has no site or the site couldn't be read. */
  site: SiteFindings | null;
  /** Why the site couldn't be read ("robots.txt disallows", "timed out"), if it couldn't. */
  siteNote: string | null;
  email: string | null;
  otherEmails: string[];
  emailFoundOn: string | null;
  mailHost: MailHost | null;
  phone: string | null;
  otherPhones: string[];
  ai: AiAnswer | null;
};
