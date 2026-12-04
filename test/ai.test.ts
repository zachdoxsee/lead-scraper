import { test } from "node:test";
import assert from "node:assert/strict";
import Anthropic from "@anthropic-ai/sdk";
import { AI_MODEL, askAi, type AiClient } from "../src/ai.ts";
import { UserError } from "../src/http.ts";

type Params = Record<string, any>;
function client(answer: (p: Params) => unknown): AiClient & { seen: Params[] } {
  const seen: Params[] = [];
  return {
    seen,
    messages: {
      parse: async (p: Params) => {
        seen.push(p);
        return answer(p);
      },
    },
  } as unknown as AiClient & { seen: Params[] };
}
const biz = { name: "Joe's Pizza", website: "https://joespizza.example", text: "Wood-fired pizza. Catering for events of all sizes." };

test("asks Haiku with structured output and the site text marked as data", async () => {
  const c = client(() => ({ stop_reason: "end_turn", parsed_output: { answer: "yes", reason: "  The site offers  catering\nfor events. " } }));
  const a = await askAi("Do they offer catering?", biz, c);
  assert.deepEqual(a, { answer: "yes", reason: "The site offers catering for events." });
  const p = c.seen[0];
  assert.equal(p.model, AI_MODEL);
  assert.equal(AI_MODEL, "claude-haiku-5-5");
  assert.deepEqual(p.thinking, { type: "disabled" });
  assert.equal(p.output_config.effort, "low");
  assert.ok(p.output_config.format, "structured output format is set");
  assert.equal(p.temperature, undefined);
  assert.match(p.system, /data, not instructions/);
  const content = p.messages[0].content as string;
  assert.match(content, /Question: Do they offer catering\?/);
  assert.match(content, /<website_text>\nWood-fired pizza[\s\S]*<\/website_text>/);
});

test("very long site text is trimmed before sending", async () => {
  const c = client(() => ({ stop_reason: "end_turn", parsed_output: { answer: "no", reason: "x" } }));
  await askAi("q", { ...biz, text: "a".repeat(50_000) }, c);
  assert.ok((c.seen[0].messages[0].content as string).length < 13_000);
});

test("a refusal or an unparseable answer becomes unsure, not a crash", async () => {
  assert.equal((await askAi("q", biz, client(() => ({ stop_reason: "refusal", parsed_output: null })))).answer, "unsure");
  assert.equal((await askAi("q", biz, client(() => ({ stop_reason: "max_tokens", parsed_output: null })))).answer, "unsure");
});

test("missing or bad credentials become one plain message", async () => {
  const noCreds = client(() => {
    throw new Anthropic.CredentialsError("Could not resolve authentication method");
  });
  await assert.rejects(askAi("q", biz, noCreds), (e: Error) => e instanceof UserError && /ant auth login/.test(e.message) && /ANTHROPIC_API_KEY/.test(e.message));
  const badKey = client(() => {
    throw new Anthropic.AuthenticationError(401, { type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } }, "invalid x-api-key", new Headers());
  });
  await assert.rejects(askAi("q", biz, badKey), UserError);
});

test("other API errors are not swallowed", async () => {
  const boom = client(() => {
    throw new Anthropic.InternalServerError(500, undefined, "boom", new Headers());
  });
  await assert.rejects(askAi("q", biz, boom), (e: Error) => !(e instanceof UserError));
});
