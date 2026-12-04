import { test } from "node:test";
import assert from "node:assert/strict";
import { classifyMx, lookupMx } from "../src/mx.ts";

test("classifies mail hosts", () => {
  assert.equal(classifyMx(["aspmx.l.google.com."]), "google");
  assert.equal(classifyMx(["acme-com.mail.protection.outlook.com"]), "microsoft");
  assert.equal(classifyMx(["mx1.zoho.com"]), "other");
  assert.equal(classifyMx([]), "none");
});

test("a missing domain is none; a timeout or other failure is other", async () => {
  const fail = (code: string) => async () => {
    throw Object.assign(new Error(code), { code });
  };
  assert.equal(await lookupMx("a@nope.invalid", { resolve: fail("ENOTFOUND") }), "none");
  assert.equal(await lookupMx("a@x.com", { resolve: fail("ESERVFAIL") }), "other");
  assert.equal(await lookupMx("a@x.com", { resolve: () => new Promise(() => {}), timeoutMs: 20 }), "other");
  assert.equal(await lookupMx("a@x.com", { resolve: async () => [{ exchange: "aspmx.l.google.com", priority: 1 }] }), "google");
});
