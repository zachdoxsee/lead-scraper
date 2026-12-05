import { test } from "node:test";
import assert from "node:assert/strict";
import { elements, removeComments, textOf } from "../src/html.ts";
import { detectBookingSetup } from "../src/booking.ts";

test('"<!--" inside a script is text, not a comment that hides the rest of the page', () => {
  const page = `<script>var s = "<!--";</script><p>Call info@acme.com</p><!-- old: sales@acme.com --><style>a::before{content:"<!--"}</style><p>Open 9-5</p>`;
  const words = textOf(page);
  assert.match(words, /info@acme\.com/);
  assert.match(words, /Open 9-5/);
  assert.doesNotMatch(words, /sales@acme/, "a real comment is still removed");
  assert.equal(detectBookingSetup(`<script>if(a<!--b)x()</script><a href="https://calendly.com/acme/30min">Book</a>`, "https://acme.com").tool, "calendly");
  assert.equal(detectBookingSetup(`<!-- <a href="https://calendly.com/acme/30min">Book</a> -->`, "https://acme.com").tool, null, "a commented-out widget doesn't count");
});

test("an unclosed comment is left alone; an unclosed script doesn't hang", () => {
  assert.equal(removeComments("<p>a</p><!-- b <p>c</p>"), "<p>a</p><!-- b <p>c</p>");
  const t = Date.now();
  removeComments("<script>" + "<!--x".repeat(100_000));
  removeComments("<!--a-->".repeat(50_000) + "<script>x</script>");
  assert.ok(Date.now() - t < 1000);
});

test('"</a" does not close a link at "</abbr>"', () => {
  assert.deepEqual(elements(`<a href="/x"><abbr>Contact</abbr> us</a>`, "a"), [{ attrs: ' href="/x"', inner: "<abbr>Contact</abbr> us" }]);
});
