/**
 * The spreadsheet. RFC 4180 quoting, a UTF-8 byte-order mark so Excel shows
 * accents right, and a guard against spreadsheet formulas: website text that
 * starts with = + - @ (or a tab or carriage return) gets a leading apostrophe,
 * so a hostile page title can't run as a formula when the file is opened.
 * Phone numbers are left as E.164 (+15125550123): they're built by this tool
 * from digits only, so they can't carry a formula.
 */
import { builderName, toolName } from "./booking.ts";
import type { Lead } from "./lead.ts";
import { pickEmail } from "./site.ts";

export const COLUMNS = [
  "name",
  "website",
  "email",
  "other_emails",
  "phone",
  "other_phones",
  "instagram",
  "facebook",
  "linkedin",
  "tiktok",
  "address",
  "summary",
  "ai_answer",
  "ai_reason",
  "online_booking",
  "website_builder",
  "no_solicitation",
  "email_found_on",
  "mail_host",
  "site_note",
  "source",
  "source_id",
  "maps_link",
  "data_credit",
] as const;
type Column = (typeof COLUMNS)[number];

const SAFE_COLUMNS = new Set<Column>(["phone", "other_phones"]);

export function cell(value: string, column?: Column): string {
  let v = value.replace(/\r\n?/g, "\n");
  if (!(column && SAFE_COLUMNS.has(column)) && /^[=+\-@\t\r]/.test(v)) v = `'${v}`;
  return /[",\n\r]|^\s|\s$/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

export function rowOf(l: Lead): Record<Column, string> {
  const b = l.business;
  const s = l.site;
  return {
    name: (b.osm?.name ?? s?.name ?? "").trim(),
    // For Google rows only the site we actually read is written: Google's own website field is Places content.
    website: s?.url ?? (b.source === "osm" ? (b.website ?? "") : ""),
    email: l.email ?? "",
    other_emails: l.otherEmails.join("; "),
    phone: l.phone ?? "",
    other_phones: l.otherPhones.join("; "),
    instagram: s?.instagram ?? "",
    facebook: s?.facebook ?? "",
    linkedin: s?.linkedin ?? "",
    tiktok: s?.tiktok ?? "",
    address: b.osm?.address ?? "",
    summary: s?.description ?? "",
    ai_answer: l.ai?.answer ?? "",
    ai_reason: l.ai?.reason ?? "",
    online_booking: s ? (toolName(s.booking.tool) ?? "none found") : "",
    website_builder: s ? (builderName(s.booking.builder) ?? "") : "",
    no_solicitation: s?.noSolicitation ? "yes" : "",
    email_found_on: l.emailFoundOn ?? "",
    mail_host: l.mailHost ?? "",
    site_note: l.siteNote ?? "",
    source: b.source === "osm" ? "OpenStreetMap" : "Google Maps",
    source_id: b.sourceId,
    maps_link: b.mapsLink,
    data_credit: b.source === "osm" ? "© OpenStreetMap contributors" : "",
  };
}

export function toCsv(leads: Lead[]): string {
  const lines = [COLUMNS.join(",")];
  for (const l of leads) {
    const r = rowOf(l);
    lines.push(COLUMNS.map((c) => cell(r[c], c)).join(","));
  }
  return "﻿" + lines.join("\r\n") + "\r\n";
}

/** The best email across the site and OpenStreetMap, the rest as extras. */
export function chooseEmail(siteEmails: string[], osmEmail: string | null, siteUrl: string | null): { email: string | null; others: string[] } {
  // OpenStreetMap's email tag can hold several ("a@x.com;b@x.com"), sometimes with "mailto:".
  const fromOsm = (osmEmail ?? "")
    .split(/[;,\s]+/)
    .map((e) => e.trim().toLowerCase().replace(/^mailto:/, ""))
    .filter((e) => /^[^@\s]+@[^@\s]+\.[a-z]{2,24}$/.test(e));
  const all = [...new Set([...siteEmails, ...fromOsm])];
  const email = pickEmail(all, siteUrl);
  return { email, others: all.filter((e) => e !== email) };
}
