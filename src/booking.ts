/**
 * How a business takes bookings, read from its own HTML. Pure and
 * deterministic: no model, only the page's markup.
 *
 *   tool     an online booking tool the page loads or links to (a script src,
 *            an iframe, a link, a form action, a data-url), by its own name
 *   form     else a quote or contact form on the site, with its maker when it
 *            can be told (Jotform, Typeform, Google Forms, the builder's form)
 *   builder  the website builder, from the generator meta and its CDN
 *
 * Only the markup counts: a tool named in the page's words ("we moved off
 * Calendly") is not a tool, and HTML comments are dropped first.
 */

import { elements, openTags, removeBetween, textOf } from "./html.ts";

export type BookingSetup = {
  /** TOOLS key, or null. */
  tool: string | null;
  /** "quote" when the form or its page asks for a quote or an estimate, else "contact"; null with no form. */
  form: "quote" | "contact" | null;
  /** FORM_TOOLS key, or null. */
  formTool: string | null;
  /** BUILDERS key, or null. */
  builder: string | null;
};

type Sig = { key: string; name: string; url?: RegExp; generator?: RegExp; marker?: RegExp };

/** Booking tools, matched on the URLs in the page's attributes only. */
export const TOOLS: readonly Sig[] = [
  { key: "square", name: "Square Appointments", url: /\b(?:book\.|app\.)?squareup\.com\/appointments|\bbook\.squareup\.com\b/i },
  { key: "squarespace_scheduling", name: "Squarespace Scheduling", url: /\bsquarespacescheduling\.com/i },
  { key: "acuity", name: "Acuity Scheduling", url: /\bacuityscheduling\.com|^(?:https?:)?\/\/(?:[\w-]+\.)?as\.me(?:[/?#]|$)/i },
  { key: "calendly", name: "Calendly", url: /\bcalendly\.com(?:[/?#]|$)/i },
  { key: "booksy", name: "Booksy", url: /\bbooksy\.com(?:[/?#]|$)/i },
  { key: "vagaro", name: "Vagaro", url: /\bvagaro\.com(?:[/?#]|$)/i },
  { key: "setmore", name: "Setmore", url: /\bsetmore\.com(?:[/?#]|$)/i },
  { key: "urable", name: "Urable", url: /\burable\.com(?:[/?#]|$)/i },
  { key: "jobber", name: "Jobber", url: /\bgetjobber\.com(?:[/?#]|$)/i },
  { key: "housecall", name: "Housecall Pro", url: /\bhousecallpro\.com(?:[/?#]|$)/i },
  { key: "shopmonkey", name: "Shopmonkey", url: /\bshopmonkey\.(?:io|cloud)(?:[/?#]|$)/i },
  { key: "tekmetric", name: "Tekmetric", url: /\btekmetric\.com(?:[/?#]|$)/i },
  { key: "mobiletechrx", name: "Mobile Tech RX", url: /\bmobiletechrx\.com(?:[/?#]|$)/i },
  { key: "orbisx", name: "OrbisX", url: /\borbisx\.(?:ca|com)(?:[/?#]|$)/i },
  { key: "tintwiz", name: "Tint Wiz", url: /\btintwiz\.com(?:[/?#]|$)/i },
  { key: "fieldd", name: "Fieldd", url: /\bfieldd\.co(?:[/?#]|$)/i },
  { key: "simplybook", name: "SimplyBook.me", url: /\bsimplybook\.(?:me|it)(?:[/?#]|$)/i },
  { key: "picktime", name: "Picktime", url: /\bpicktime\.com(?:[/?#]|$)/i },
  { key: "schedulicity", name: "Schedulicity", url: /\bschedulicity\.com(?:[/?#]|$)/i },
  { key: "fresha", name: "Fresha", url: /\bfresha\.com(?:[/?#]|$)/i },
  { key: "glossgenius", name: "GlossGenius", url: /\bglossgenius\.com(?:[/?#]|$)/i },
  { key: "youcanbookme", name: "YouCanBookMe", url: /\byoucanbook\.me(?:[/?#]|$)/i },
  { key: "zoho_bookings", name: "Zoho Bookings", url: /\bzohobookings\.com|\bbookings\.zoho\.(?:com|eu|in)/i },
  { key: "google_calendar", name: "Google Calendar", url: /\bcalendar\.app\.google\/|\bcalendar\.google\.com\/calendar\/(?:u\/\d+\/)?appointments/i },
  // Only its booking widget: the same hosts serve a chat bubble, which is not booking.
  { key: "gohighlevel", name: "GoHighLevel", url: /(?:leadconnectorhq\.com|msgsndr\.com)\/widget\/(?:booking|bookings|appointment|group)s?\//i },
  // Restaurants, salons, clinics, trades and general schedulers, so the "online booking" filter works for any niche.
  { key: "opentable", name: "OpenTable", url: /\bopentable\.(?:com|ca|co\.uk|de|ie|com\.au|com\.mx|jp)(?:[/?#]|$)/i },
  { key: "resy", name: "Resy", url: /\bresy\.com(?:[/?#]|$)/i },
  { key: "tock", name: "Tock", url: /\bexploretock\.com(?:[/?#]|$)/i },
  { key: "sevenrooms", name: "SevenRooms", url: /\bsevenrooms\.com(?:[/?#]|$)/i },
  { key: "mindbody", name: "Mindbody", url: /\bmindbodyonline\.com(?:[/?#]|$)|\bmindbody\.io(?:[/?#]|$)/i },
  { key: "booker", name: "Booker", url: /\bbooker\.com(?:[/?#]|$)/i },
  { key: "styleseat", name: "StyleSeat", url: /\bstyleseat\.com(?:[/?#]|$)/i },
  { key: "timely", name: "Timely", url: /\bgettimely\.com(?:[/?#]|$)/i },
  { key: "phorest", name: "Phorest", url: /\bphorest\.com(?:[/?#]|$)/i },
  { key: "treatwell", name: "Treatwell", url: /\btreatwell\.(?:co\.uk|ie|de|fr|nl|it|es|at|ch|be|pt|se|gr|lt|lv|ee)(?:[/?#]|$)/i },
  { key: "planity", name: "Planity", url: /\bplanity\.com(?:[/?#]|$)/i },
  { key: "zocdoc", name: "Zocdoc", url: /\bzocdoc\.com(?:[/?#]|$)/i },
  { key: "nexhealth", name: "NexHealth", url: /\bnexhealth\.com(?:[/?#]|$)/i },
  { key: "janeapp", name: "Jane", url: /\bjaneapp\.com(?:[/?#]|$)/i },
  { key: "doctolib", name: "Doctolib", url: /\bdoctolib\.(?:fr|de|it)(?:[/?#]|$)/i },
  { key: "servicetitan", name: "ServiceTitan", url: /\bservicetitan\.com(?:[/?#]|$)/i },
  { key: "hubspot_meetings", name: "HubSpot Meetings", url: /\bmeetings(?:-[a-z0-9]+)?\.hubspot\.com\//i },
  { key: "ms_bookings", name: "Microsoft Bookings", url: /\boutlook\.office365\.com\/(?:owa\/calendar|book)\/|\bbook\.ms\//i },
  { key: "calcom", name: "Cal.com", url: /^(?:https?:)?\/\/(?:app\.)?cal\.com\/[\w-]/i },
  { key: "tidycal", name: "TidyCal", url: /\btidycal\.com\//i },
];

const WIX_BOOKINGS: Sig = { key: "wix_bookings", name: "Wix Bookings" };
/** Wix Bookings' app id in the page's own data, or a Wix site's booking pages. */
const WIX_BOOKINGS_APP = /13d21c63-b5ec-5912-8397-c3a5ddb27a97/i;
const WIX_BOOKING_PATH = /(?:^|\/)(?:book-online|booking-calendar|service-page)(?:[/?#]|$)/i;

/** Site builders: the generator meta wins, else the builder with the most CDN hits. */
export const BUILDERS: readonly Sig[] = [
  { key: "wordpress", name: "WordPress", generator: /wordpress/i, url: /\/wp-content\/|\/wp-includes\//i },
  { key: "squarespace", name: "Squarespace", generator: /squarespace/i, url: /\bsquarespace(?:-cdn)?\.com|\bsqspcdn\.com/i, marker: /Static\.SQUARESPACE_CONTEXT|<!-- This is Squarespace\. -->/ },
  { key: "wix", name: "Wix", generator: /\bwix(?:\.com)?\b/i, url: /\bwixstatic\.com|\bparastorage\.com|\bwixsite\.com/i },
  { key: "webflow", name: "Webflow", generator: /webflow/i, url: /\bwebsite-files\.com|\bwebflow\.(?:io|com)/i, marker: /\bdata-wf-(?:site|page)=/ },
  { key: "duda", name: "Duda", generator: /\bduda\b/i, url: /\bcdn-website\.com|\bmultiscreensite\.com/i },
  { key: "square_online", name: "Square Online", generator: /square online/i, url: /^(?:https?:)?\/\/[\w.-]+\.square\.site(?:[/?#]|$)/i },
  { key: "weebly", name: "Weebly", generator: /weebly/i, url: /\beditmysite\.com|\bweebly\.com/i },
  { key: "godaddy", name: "GoDaddy", generator: /go ?daddy|starfield/i, url: /\bwsimg\.com|\bgodaddysites\.com/i },
  { key: "shopify", name: "Shopify", generator: /shopify/i, url: /\bcdn\.shopify\.com|\bmyshopify\.com/i, marker: /\bShopify\.shop\s*=/ },
];

/** Who made the form: a third-party embed, a plugin, or the builder's own form block. */
export const FORM_TOOLS: readonly Sig[] = [
  { key: "jotform", name: "Jotform", url: /\bjotform\.(?:com|us)|\bjotfor\.ms(?:[/?#]|$)/i },
  { key: "typeform", name: "Typeform", url: /\btypeform\.com(?:[/?#]|$)/i, marker: /\bdata-tf-(?:widget|live|popup|slider|popover|sidetab)\s*=/i },
  { key: "google_forms", name: "Google Forms", url: /\bdocs\.google\.com\/forms\/|\bforms\.gle\//i },
  { key: "cognito", name: "Cognito Forms", url: /\bcognitoforms\.com(?:[/?#]|$)/i },
  { key: "formstack", name: "Formstack", url: /\bformstack\.com(?:[/?#]|$)/i },
  { key: "hubspot", name: "HubSpot", url: /\bhsforms\.(?:net|com)(?:[/?#]|$)/i },
  { key: "gravity_forms", name: "Gravity Forms", marker: /\bclass\s*=\s*["'][^"']{0,500}\bgform_wrapper\b/i },
  { key: "contact_form_7", name: "Contact Form 7", marker: /\bclass\s*=\s*["'][^"']{0,500}\bwpcf7-form\b/i },
  { key: "wpforms", name: "WPForms", marker: /\bclass\s*=\s*["'][^"']{0,500}\bwpforms-form\b/i },
  { key: "squarespace_form", name: "Squarespace form", marker: /\bclass\s*=\s*["'][^"']{0,500}\bsqs-block-form\b/i },
  { key: "wix_form", name: "Wix form", marker: /14ce1214-b278-a7e4-1373-00cebd1bef7c|225dd912-7dea-4738-8688-4b8c6955ffc2/i },
];

const byKey = (list: readonly Sig[], key: string | null | undefined) => (key ? (list.find((s) => s.key === key) ?? null) : null);

export const toolName = (key: string | null | undefined): string | null => byKey([...TOOLS, WIX_BOOKINGS], key)?.name ?? null;
export const builderName = (key: string | null | undefined): string | null => byKey(BUILDERS, key)?.name ?? null;
export const formToolName = (key: string | null | undefined): string | null => byKey(FORM_TOOLS, key)?.name ?? null;

// ─── reading the markup ─────────────────────────────────────────────────────

const ATTR_URL = /\b(?:src|href|action|data-src|data-url|data-href)\s*=\s*(?:"([^"]{0,2048})"|'([^']{0,2048})')/gi;

/** Every URL the page's attributes carry. */
export function attributeUrls(html: string): string[] {
  return [...html.matchAll(ATTR_URL)].map((m) => (m[1] ?? m[2] ?? "").trim()).filter(Boolean);
}

function generatorOf(html: string): string {
  for (const tag of openTags(html, "meta")) {
    if (!/\bname\s*=\s*["']generator["']/i.test(tag)) continue;
    const c = /\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(tag);
    if (c) return c[1] ?? c[2] ?? "";
  }
  return "";
}

const sameSite = (u: string, host: string) => {
  if (/^\/(?!\/)/.test(u) || !/^[a-z]+:|^\/\//i.test(u)) return true;
  try {
    return new URL(u, "https://x.invalid").hostname.replace(/^www\./, "") === host;
  } catch {
    return false;
  }
};

function builderIn(html: string, urls: string[]): string | null {
  const gen = generatorOf(html);
  if (gen) {
    const hit = BUILDERS.find((b) => b.generator?.test(gen));
    if (hit) return hit.key;
  }
  let best: { key: string; n: number } | null = null;
  for (const b of BUILDERS) {
    const n = (b.url ? urls.filter((u) => b.url!.test(u)).length : 0) + (b.marker?.test(html) ? 1 : 0);
    if (n > 0 && (!best || n > best.n)) best = { key: b.key, n };
  }
  return best?.key ?? null;
}

/** The page's forms that take a request: a textarea, or three or more fields; never search, sign-in, cart or a newsletter box. */
function requestForms(html: string): string[] {
  return elements(html, "form")
    .filter(({ attrs, inner }) => {
      const action = /\baction\s*=\s*["']([^"']*)/i.exec(attrs)?.[1] ?? "";
      if (/\brole\s*=\s*["']search/i.test(attrs) || /\/(search|cart|login|account|subscribe|newsletter)\b/i.test(action)) return false;
      if (/\btype\s*=\s*["'](search|password)["']/i.test(inner) || /\bname\s*=\s*["'](s|q)["']/i.test(inner)) return false;
      if (/<textarea\b/i.test(inner)) return true;
      const fields = openTags(inner, "input").filter((t) => !/\btype\s*=\s*["']?(hidden|submit|button|checkbox|radio|image|reset)\b/i.test(t));
      return fields.length + (inner.match(/<select\b/gi) ?? []).length >= 3;
    })
    .map(({ attrs, inner }) => `<form${attrs}>${inner}</form>`);
}

const QUOTE_WORDS = /\b(quotes?|estimates?)\b/i;
const strip = (s: string) => textOf(s);

/**
 * One page's booking setup. `pageUrl` lets a Wix site's own booking pages
 * (/book-online) count as Wix Bookings.
 */
export function detectBookingSetup(rawHtml: string, pageUrl?: string | null): BookingSetup {
  const html = removeBetween(rawHtml, "<!--", "-->");
  const urls = attributeUrls(html);
  const builder = builderIn(rawHtml, pageUrl ? [pageUrl, ...urls] : urls);
  const host = (() => {
    try {
      return pageUrl ? new URL(pageUrl).hostname.replace(/^www\./, "") : "";
    } catch {
      return "";
    }
  })();

  let tool = TOOLS.find((t) => urls.some((u) => t.url!.test(u)))?.key ?? null;
  if (!tool && builder === "wix" && (WIX_BOOKINGS_APP.test(html) || urls.some((u) => sameSite(u, host) && WIX_BOOKING_PATH.test(u.replace(/^(?:https?:)?\/\/[^/]+/i, ""))))) tool = WIX_BOOKINGS.key;

  const embedded = FORM_TOOLS.find((f) => (f.url && urls.some((u) => f.url!.test(u))) || f.marker?.test(html));
  const forms = requestForms(html);
  const hasForm = !!embedded || forms.length > 0;
  const form: BookingSetup["form"] = !hasForm ? null : QUOTE_WORDS.test(strip(forms.join(" "))) || QUOTE_WORDS.test(strip(html)) ? "quote" : "contact";
  return { tool, form, formTool: hasForm ? (embedded?.key ?? null) : null, builder };
}

/** Two pages of one site as one: the first page wins a tie; a quote form beats a contact form. */
export function mergeBookingSetup(a: BookingSetup | null | undefined, b: BookingSetup | null | undefined): BookingSetup | null {
  if (!a) return b ?? null;
  if (!b) return a;
  return {
    tool: a.tool ?? b.tool,
    form: a.form === "quote" || b.form === "quote" ? "quote" : (a.form ?? b.form),
    formTool: a.formTool ?? b.formTool,
    builder: a.builder ?? b.builder,
  };
}
