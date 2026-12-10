import type { Llm } from "../ai/loop.js";

export const LANG_NAMES = { en: "English", pt: "Brazilian Portuguese", es: "Latin American Spanish" } as const;
export type TLang = keyof typeof LANG_NAMES;
export const isTLang = (v: unknown): v is TLang => typeof v === "string" && Object.prototype.hasOwnProperty.call(LANG_NAMES, v);

export const MAX_ITEMS = 40;
export const MAX_CHARS = 9_000;
const cache = new Map<string, string>();
const CACHE_MAX = 4_000;

const SYSTEM = (lang: TLang) => `You translate the text of a money app into ${LANG_NAMES[lang]}. You get a JSON array of strings. Reply with ONLY a JSON array of the same length, each string translated, in the same order. Rules: keep numbers, amounts, currency codes, wallet addresses, links, slash commands (like /passkey), code-like words and product names (moopay, NEAR, USDC) exactly as they are. Keep line breaks and tone. If a string is already in ${LANG_NAMES[lang]}, return it unchanged. Never add notes.`;

/** Parses the model's answer: a JSON array of strings, possibly inside a code fence. */
export function parseList(text: string, n: number): string[] | null {
  const m = /\[[\s\S]*\]/.exec(text);
  if (!m) return null;
  try {
    const v = JSON.parse(m[0]) as unknown;
    return Array.isArray(v) && v.length === n && v.every((x) => typeof x === "string") ? (v as string[]) : null;
  } catch { return null; }
}

/** Translates texts with the app's own model. Remembers answers, so the same sentence is only translated once. Failures return the original text. */
export async function translateTexts(llm: Llm, model: string, lang: TLang, texts: string[]): Promise<string[]> {
  const out = texts.slice();
  const todo: number[] = [];
  texts.forEach((t, i) => { const hit = cache.get(lang + "\u0000" + t); if (hit !== undefined) out[i] = hit; else todo.push(i); });
  if (!todo.length) return out;
  try {
    const r = await llm.messages.create({ model, max_tokens: 4096, system: SYSTEM(lang), messages: [{ role: "user", content: JSON.stringify(todo.map((i) => texts[i])) }] });
    const said = (r.content as { type: string; text?: string }[]).filter((b) => b.type === "text").map((b) => b.text ?? "").join("");
    const list = parseList(said, todo.length);
    if (!list) { console.error("[moopay] translate: the model did not return a list"); return out; }
    todo.forEach((i, k) => {
      const tr = list[k]!.slice(0, texts[i]!.length * 3 + 40);
      out[i] = tr;
      if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value as string);
      cache.set(lang + "\u0000" + texts[i], tr);
    });
  } catch (e) { console.error(`[moopay] translate failed${(e as { status?: number }).status ? " " + (e as { status?: number }).status : ""}${process.env["MOOPAY_DEBUG"] ? ": " + String((e as Error).message).slice(0, 200) : ""}`); /* the page keeps the original words */ }
  return out;
}
