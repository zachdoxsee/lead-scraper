/**
 * What a business's own website says about it. Pure: HTML in, findings out,
 * so the crawler and the tests read a site the same way.
 *
 * This is where contact details come from. Google's Places terms let a tool
 * keep a place_id and nothing else, so the name, email, phone and socials in
 * the spreadsheet are the ones the business published itself, with the page
 * each was read on.
 */
import { detectBookingSetup, mergeBookingSetup, type BookingSetup } from "./booking.ts";
import { elements, openTags, safeDecode, stripTags, textOf } from "./html.ts";
import { phonesIn } from "./phones.ts";

export type SiteFindings = {
  /** The page that was read (after redirects). */
  url: string;
  /** The business's own name for itself: og:site_name, else the best part of the title. */
  name: string | null;
  /** One line about the business: the meta description, else its first real sentence. */
  description: string | null;
  emails: string[];
  /** E.164, like +15125550123. */
  phones: string[];
  instagram: string | null;
  facebook: string | null;
  linkedin: string | null;
  tiktok: string | null;
  booking: BookingSetup;
  /** The site says "no solicitation" somewhere. */
  noSolicitation: boolean;
  /** Up to two same-site pages worth reading next: contact first, then about or booking. */
  nextPages: string[];
  /** The visible words, squashed and capped: what keyword filters and the AI check read. */
  text: string;
};

// ─── small HTML readers (regex on purpose: no parser dependency) ─────────────

const attr = (tag: string, name: string): string | null =>
  new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, "i").exec(tag)?.slice(2).find((v) => v !== undefined) ?? null;

const tagsOf = (html: string, el: string): string[] => openTags(html, el);

function metaContent(html: string, keys: string[]): string | null {
  for (const tag of tagsOf(html, "meta")) {
    const who = (attr(tag, "property") ?? attr(tag, "name") ?? "").toLowerCase();
    if (keys.includes(who)) {
      const v = attr(tag, "content");
      if (v && v.trim()) return v;
    }
  }
  return null;
}

const anchors = (html: string): { href: string; text: string }[] =>
  elements(html, "a").map((m) => ({
    href: attr(m.attrs, "href") ?? "",
    text: stripTags(m.inner).replace(/\s+/g, " ").trim().slice(0, 300),
  }));

const abs = (href: string, base: string): string | null => {
  try {
    return new URL(href, base).toString();
  } catch {
    return null;
  }
};

/** A code point from an entity; surrogates and out-of-range numbers become a space, as browsers do (near enough). */
const safeChar = (n: number): string => (n > 0 && n < 0x110000 && (n < 0xd800 || n > 0xdfff) ? String.fromCodePoint(n) : " ");

export const decodeEntities = (s: string): string =>
  s
    .replace(/&#x([0-9a-f]{1,6});/gi, (_, h: string) => safeChar(parseInt(h, 16)))
    .replace(/&#(\d{1,7});/g, (_, d: string) => safeChar(Number(d)))
    .replace(/&nbsp;/g, " ")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");

const hostOf = (url: string | null): string => {
  try {
    return url ? new URL(url).hostname.replace(/^www\./, "").toLowerCase() : "";
  } catch {
    return "";
  }
};

/** The words a visitor sees: no scripts, styles or tags, squashed. */
export function visibleText(html: string, cap = 6000): string {
  return decodeEntities(textOf(html))
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, cap);
}

// ─── emails ──────────────────────────────────────────────────────────────────

const EMAIL = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,24}/gi;

/** Addresses no person reads, placeholders, and the website builder's own addresses. */
const JUNK_EMAIL =
  /(^|@)(sentry|wixpress|example|domain|email|yourname|yoursite|yourdomain|name|user|test|noreply|no-reply|donotreply|do-not-reply|privacy|abuse|webmaster|postmaster)\b|\.(png|jpe?g|gif|webp|svg|avif)$|@(sentry\.io|wix\.com|squarespace\.com|godaddy\.com|wordpress\.com|shopify\.com|ingest\.)/i;

export function emailsIn(html: string): string[] {
  const out = new Set<string>();
  const decoded = decodeEntities(html);
  for (const m of decoded.matchAll(/mailto:([^"'?>\s]{1,320})/gi)) {
    // A stray "%" in a mailto link makes decodeURIComponent throw.
    let raw = m[1];
    try {
      raw = decodeURIComponent(raw);
    } catch {
      // kept as written; the address check below decides
    }
    const e = raw.trim().toLowerCase().match(EMAIL)?.[0];
    if (e) out.add(e);
  }
  // Token by token, so a huge run of letters can't make the pattern backtrack across the page.
  for (const token of visibleText(decoded, 200_000).split(/[\s<>"'(),;:[\]{}|\\]+/)) {
    if (token.length > 254 || !token.includes("@")) continue;
    for (const m of token.matchAll(EMAIL)) out.add(m[0].toLowerCase());
  }
  return [...out].map((e) => e.replace(/\.+$/, "")).filter((e) => !JUNK_EMAIL.test(e) && e.length <= 80);
}

/**
 * The one address to write to. An address on the business's own domain beats
 * a free mailbox, and a general inbox beats billing, careers and the like.
 */
export function pickEmail(emails: string[], siteUrl: string | null): string | null {
  if (!emails.length) return null;
  const host = hostOf(siteUrl);
  const rank = (e: string): number => {
    const [local, domain] = e.split("@");
    let r = 0;
    if (host && (domain === host || domain.endsWith(`.${host}`) || host.endsWith(`.${domain}`))) r += 10;
    if (/^(info|hello|hi|contact|enquiries|inquiries|enquiry|inquiry|office|admin|book|booking|bookings|appointments|reservations|service|sales|shop|team|mail)$/.test(local)) r += 3;
    if (/^(billing|accounts|accounting|invoices|careers|jobs|hr|recruiting|press|media|marketing|support|legal|dpo|gdpr)$/.test(local)) r -= 4;
    return r;
  };
  return [...emails].sort((a, b) => rank(b) - rank(a))[0];
}

// ─── socials ─────────────────────────────────────────────────────────────────

const IG_NOT_A_HANDLE = new Set(["p", "reel", "reels", "explore", "stories", "accounts", "tv", "about", "developer", "legal", "direct", "share"]);

export function instagramIn(html: string): string | null {
  for (const m of html.matchAll(/instagram\.com\/([A-Za-z0-9._]{1,30})/g)) {
    const h = m[1].replace(/\.+$/, "").toLowerCase();
    if (h && !IG_NOT_A_HANDLE.has(h)) return `https://www.instagram.com/${h}`;
  }
  return null;
}

export function facebookIn(html: string): string | null {
  const m = /facebook\.com\/((?!sharer|share|plugins|tr\b|tr\?|dialog|login|privacy|policies|help)[A-Za-z0-9.\-]{2,80})/i.exec(html);
  return m ? `https://www.facebook.com/${m[1].replace(/\/+$/, "")}` : null;
}

export function linkedinIn(html: string): string | null {
  const m = /linkedin\.com\/(company|in|school)\/([A-Za-z0-9_%\-]{2,100})/i.exec(html);
  return m ? `https://www.linkedin.com/${m[1].toLowerCase()}/${m[2]}` : null;
}

export function tiktokIn(html: string): string | null {
  const m = /tiktok\.com\/@([A-Za-z0-9._]{2,24})/i.exec(html);
  return m ? `https://www.tiktok.com/@${m[1].replace(/\.+$/, "")}` : null;
}

// ─── name and description ────────────────────────────────────────────────────

const GENERIC_PART = /^(home|homepage|home page|welcome|official (web)?site|index|main|start|startseite|accueil|inicio)$/i;
const core = (s: string) => s.toLowerCase().replace(/&/g, "and").replace(/[^a-z0-9]/g, "");

/**
 * "Austin Roofing Experts | Home" → "Austin Roofing Experts". When a title has
 * several parts, the one that matches the domain wins ("Roof Repair in Austin –
 * ABC Roofing" on abcroofing.com → "ABC Roofing"); else the first non-generic part.
 */
export function nameFromTitle(title: string, url: string): string | null {
  const parts = decodeEntities(title)
    .split(/\s+[|·•:–—-]\s+|\s*\|\s*|\s+::\s+/)
    .map((p) => p.replace(/\s+/g, " ").trim())
    .filter((p) => p && !GENERIC_PART.test(p));
  if (!parts.length) return null;
  const label = hostOf(url).split(".").slice(0, -1).join("").replace(/[^a-z0-9]/g, "");
  if (label.length >= 3) {
    const hit = parts.find((p) => {
      const c = core(p);
      return c.length >= 3 && (label.includes(c) || c.includes(label));
    });
    if (hit) return hit;
  }
  return parts[0];
}

function descriptionOf(html: string, text: string): string | null {
  const meta = metaContent(html, ["description", "og:description", "twitter:description"]);
  const clean = (s: string) => decodeEntities(s).replace(/\s+/g, " ").trim();
  if (meta && clean(meta).length >= 20) return clean(meta).slice(0, 240);
  const sentence = text.split(/(?<=[.!?])\s+/).find((s) => s.length >= 40 && s.length <= 300 && /[a-z]/.test(s));
  return sentence ? sentence.slice(0, 240) : null;
}

// ─── the whole read ──────────────────────────────────────────────────────────

/** Pages worth reading after the home page, in order of how likely they hold contact details. */
const NEXT_PAGE: RegExp[] = [
  /\b(contact|contact[- ]us|get in touch|reach us|kontakt|contacto|contactez|impressum)\b/i,
  /\b(about|about[- ]us|our story|team|who we are|uber uns|qui sommes)\b/i,
  /\b(book|booking|schedule|appointment|reservations?|get a quote|request a quote|quote|estimate|locations?)\b/i,
];

export function readSite(html: string, url: string, country: string | null): SiteFindings {
  const host = hostOf(url);
  const text = visibleText(html);
  const here = url.split("#")[0];

  // Same-site links that look like contact, about or booking pages, best first.
  const found: { url: string; rank: number }[] = [];
  for (const a of anchors(html)) {
    if (!a.href || a.href.startsWith("#") || /^(mailto|tel|sms|javascript|whatsapp):/i.test(a.href)) continue;
    const rank = NEXT_PAGE.findIndex((re) => re.test(a.text) || re.test(safeDecode(a.href)));
    if (rank < 0) continue;
    const full = abs(a.href, url)?.split("#")[0];
    if (!full || full === here || hostOf(full) !== host || /\.(pdf|jpe?g|png|webp|gif|zip|docx?)$/i.test(new URL(full).pathname)) continue;
    if (!found.some((f) => f.url === full)) found.push({ url: full, rank });
  }
  found.sort((a, b) => a.rank - b.rank);
  const nextPages = found.slice(0, 2).map((f) => f.url);

  const siteName = metaContent(html, ["og:site_name", "application-name"]);
  const title = metaContent(html, ["og:title"]) ?? /<title[^>]{0,300}>([^<]{1,200})/i.exec(html)?.[1] ?? null;
  const name = siteName ? decodeEntities(siteName).replace(/\s+/g, " ").trim() : title ? nameFromTitle(title, url) : null;

  return {
    url,
    name,
    description: descriptionOf(html, text),
    emails: emailsIn(html),
    phones: phonesIn(html, country),
    instagram: instagramIn(html),
    facebook: facebookIn(html),
    linkedin: linkedinIn(html),
    tiktok: tiktokIn(html),
    booking: detectBookingSetup(html, url),
    noSolicitation: /\bno (unsolicited|solicitation|solicitations|soliciting)\b|\bdo not solicit\b|\bno sales (calls|emails|pitches)\b/i.test(text),
    nextPages,
    text,
  };
}

/** Two reads of one site (home + another page) as one. The first page wins ties. */
export function mergeFindings(a: SiteFindings, b: SiteFindings | null): SiteFindings {
  if (!b) return a;
  const uniq = <T>(xs: T[]) => [...new Set(xs)];
  return {
    ...a,
    name: a.name ?? b.name,
    description: a.description ?? b.description,
    emails: uniq([...a.emails, ...b.emails]),
    phones: uniq([...a.phones, ...b.phones]).slice(0, 5),
    instagram: a.instagram ?? b.instagram,
    facebook: a.facebook ?? b.facebook,
    linkedin: a.linkedin ?? b.linkedin,
    tiktok: a.tiktok ?? b.tiktok,
    booking: mergeBookingSetup(a.booking, b.booking) ?? a.booking,
    noSolicitation: a.noSolicitation || b.noSolicitation,
    text: `${a.text} ${b.text}`.slice(0, 16000),
  };
}
