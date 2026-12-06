import test from "node:test";
import assert from "node:assert/strict";
import { isTLang, parseList, translateTexts } from "../../src/server/translate.js";
import type { Llm } from "../../src/ai/loop.js";

const llmSaying = (text: string, calls: { n: number } = { n: 0 }): Llm => ({ messages: { create: async () => { calls.n++; return { content: [{ type: "text", text }], stop_reason: "end_turn" } as never; } } });

test("translate: only the three languages are accepted, and the model's list is parsed strictly", () => {
  assert.ok(isTLang("pt") && isTLang("es") && isTLang("en") && !isTLang("fr") && !isTLang("__proto__") && !isTLang(undefined));
  assert.deepEqual(parseList('```json\n["a","b"]\n```', 2), ["a", "b"]);
  assert.equal(parseList('["a"]', 2), null);
  assert.equal(parseList("no list", 1), null);
  assert.equal(parseList("[1,2]", 2), null);
});

test("translate: answers are remembered, and a bad answer leaves the original words", async () => {
  const calls = { n: 0 };
  const llm = llmSaying('["Olá, mundo xyz1"]', calls);
  assert.deepEqual(await translateTexts(llm, "m", "pt", ["Hello world xyz1"]), ["Olá, mundo xyz1"]);
  assert.deepEqual(await translateTexts(llm, "m", "pt", ["Hello world xyz1"]), ["Olá, mundo xyz1"]);
  assert.equal(calls.n, 1, "the second ask came from memory");
  assert.deepEqual(await translateTexts(llmSaying("garbage"), "m", "es", ["Hello again xyz2"]), ["Hello again xyz2"]);
  const boom: Llm = { messages: { create: async () => { throw new Error("down"); } } };
  assert.deepEqual(await translateTexts(boom, "m", "es", ["Hello third xyz3"]), ["Hello third xyz3"]);
});
