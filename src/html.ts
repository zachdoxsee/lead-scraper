/**
 * Small HTML helpers that run in linear time. Websites are untrusted: a page
 * full of unclosed tags would make the obvious regexes (<script[\s\S]*?</script>)
 * scan the rest of the page again from every "<", which takes minutes on a
 * 768 KB page and freezes the run. These walk the page once with indexOf.
 */

/** Lower-cases A-Z only, so every index still lines up with the original string. */
const asciiLower = (s: string) => s.replace(/[A-Z]+/g, (m) => m.toLowerCase());

/** After "<tag": whitespace, ">" or "/" (so "<a" doesn't match "<abbr"). */
const endsTagName = (code: number) => Number.isNaN(code) || code === 0x3e || code === 0x2f || code === 0x20 || (code >= 0x09 && code <= 0x0d);

function nextOpen(lower: string, open: string, from: number): number {
  let i = lower.indexOf(open, from);
  while (i >= 0 && !endsTagName(lower.charCodeAt(i + open.length))) i = lower.indexOf(open, i + 1);
  return i;
}

/** Removes everything from each `start` to the following `end`; an unclosed one runs to the end of the page. */
export function removeBetween(html: string, start: string, end: string, replacement = " "): string {
  let out = "";
  let at = 0;
  for (;;) {
    const i = html.indexOf(start, at);
    if (i < 0) break;
    out += html.slice(at, i) + replacement;
    const j = html.indexOf(end, i + start.length);
    at = j < 0 ? html.length : j + end.length;
  }
  return out + html.slice(at);
}

/** Removes every <tag ...>...</tag> block, any case. An unclosed block runs to the end. */
export function removeBlocks(html: string, tag: string, replacement = " "): string {
  const lower = asciiLower(html);
  const open = `<${tag}`;
  const close = `</${tag}`;
  let out = "";
  let at = 0;
  for (;;) {
    const i = nextOpen(lower, open, at);
    if (i < 0) break;
    out += html.slice(at, i) + replacement;
    const j = lower.indexOf(close, i + open.length);
    const gt = j < 0 ? -1 : lower.indexOf(">", j);
    at = gt < 0 ? html.length : gt + 1;
  }
  return out + html.slice(at);
}

/** Every <...> replaced by a space. Text after a "<" that never closes is kept. */
export function stripTags(html: string, replacement = " "): string {
  let out = "";
  let at = 0;
  for (;;) {
    const i = html.indexOf("<", at);
    if (i < 0) break;
    const j = html.indexOf(">", i + 1);
    if (j < 0) break;
    out += html.slice(at, i) + replacement;
    at = j + 1;
  }
  return out + html.slice(at);
}

/** The visible words of a page: comments, scripts, styles and tags removed. */
export function textOf(html: string): string {
  let s = removeBetween(html, "<!--", "-->");
  for (const t of ["script", "style", "noscript", "template"]) s = removeBlocks(s, t);
  return stripTags(s);
}

/** Each opening tag `<tag ...>` as written, up to `max`. */
export function openTags(html: string, tag: string, max = 5000): string[] {
  const lower = asciiLower(html);
  const open = `<${tag}`;
  const out: string[] = [];
  let at = 0;
  while (out.length < max) {
    const i = nextOpen(lower, open, at);
    if (i < 0) break;
    const gt = lower.indexOf(">", i);
    if (gt < 0) break;
    out.push(html.slice(i, gt + 1));
    at = gt + 1;
  }
  return out;
}

/** Each `<tag attrs>inner</tag>`, up to `max`. Stops at the first one that never closes. */
export function elements(html: string, tag: string, max = 5000): { attrs: string; inner: string }[] {
  const lower = asciiLower(html);
  const open = `<${tag}`;
  const close = `</${tag}`;
  const out: { attrs: string; inner: string }[] = [];
  let at = 0;
  while (out.length < max) {
    const i = nextOpen(lower, open, at);
    if (i < 0) break;
    const gt = lower.indexOf(">", i);
    if (gt < 0) break;
    const c = lower.indexOf(close, gt + 1);
    if (c < 0) break;
    out.push({ attrs: html.slice(i + open.length, gt), inner: html.slice(gt + 1, c) });
    const end = lower.indexOf(">", c);
    at = end < 0 ? html.length : end + 1;
  }
  return out;
}

/** decodeURIComponent that never throws (old Latin-1 links like /caf%E9 come back as written). */
export function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}
