/**
 * Phone numbers on a page, anywhere in the world, as E.164 (+442079460958).
 * tel: links first, then the visible text. The area's country lets local
 * formats ("030 1234567" in Germany) be read; without one, only numbers
 * written with their + country code are.
 */
import { findPhoneNumbersInText, parsePhoneNumberFromString, type CountryCode } from "libphonenumber-js/max";

const ATTR_OR_TAG = /<script\b[\s\S]*?<\/script>|<style\b[\s\S]*?<\/style>|<!--[\s\S]*?-->|<[^>]+>/gi;

/** North American 555-01XX numbers are fictional (used in films and templates). */
const fictional = (e164: string) => /^\+1\d{3}555\d{4}$/.test(e164);

export function phonesIn(html: string, country: string | null): string[] {
  const cc = (country?.toUpperCase() || undefined) as CountryCode | undefined;
  const out = new Set<string>();
  const keep = (e164: string | undefined) => {
    if (e164 && !fictional(e164)) out.add(e164);
  };
  for (const m of html.matchAll(/tel:([+\d().\s%-]{6,24})/gi)) {
    let raw = m[1];
    try {
      raw = decodeURIComponent(raw);
    } catch {
      // kept as written
    }
    const p = parsePhoneNumberFromString(raw.trim(), cc);
    if (p?.isValid()) keep(p.number);
  }
  const text = html.replace(ATTR_OR_TAG, " ").replace(/&nbsp;|&#160;/g, " ").replace(/\s+/g, " ");
  for (const f of findPhoneNumbersInText(text.slice(0, 200_000), cc ? { defaultCountry: cc } : undefined)) {
    if (f.number.isValid()) keep(f.number.number);
  }
  return [...out].slice(0, 5);
}

/** A number as a listing wrote it ("+1 512-555-0123", "030 1234567;030 7654321"), as E.164. */
export function normalizePhones(raw: string | null | undefined, country: string | null): string[] {
  if (!raw) return [];
  const cc = (country?.toUpperCase() || undefined) as CountryCode | undefined;
  const out: string[] = [];
  for (const part of raw.split(/[;,/]/)) {
    const p = parsePhoneNumberFromString(part.trim(), cc);
    if (p?.isValid() && !fictional(p.number) && !out.includes(p.number)) out.push(p.number);
  }
  return out;
}
