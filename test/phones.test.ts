import { test } from "node:test";
import assert from "node:assert/strict";
import { phonesIn } from "../src/phones.ts";

test("US numbers from tel: links and text, fictional 555 numbers dropped", () => {
  const page = `<a href="tel:+1-512-867-5309">Call</a><p>Office: (512) 555-0199</p><p>Fax (737) 212-4400</p>`;
  assert.deepEqual(phonesIn(page, "US"), ["+15128675309", "+17372124400"]);
});

test("UK and German local formats need the country", () => {
  assert.deepEqual(phonesIn(`<p>Call us on 020 7946 0958</p>`, "GB"), ["+442079460958"]);
  assert.deepEqual(phonesIn(`<p>Telefon: 030 12345678</p>`, "DE"), ["+493012345678"]);
});

test("without a country only numbers with a + code are read", () => {
  assert.deepEqual(phonesIn(`<p>020 7946 0958 or +44 20 7946 0958</p>`, null), ["+442079460958"]);
});

test("numbers inside scripts, styles and attributes are ignored; at most five", () => {
  assert.deepEqual(phonesIn(`<script>var id = "5128675309";</script><div data-x="5128675309"></div>`, "US"), []);
  const many = Array.from({ length: 8 }, (_, i) => `<p>(512) 86${i}-5309</p>`).join("");
  assert.equal(phonesIn(many, "US").length, 5);
});
