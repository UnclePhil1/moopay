import test from "node:test";
import assert from "node:assert/strict";
import { detectVoiceLang, guessLang, pickVoice, speakable, SPEECH_LOCALE, VOICE_COPY, VOICE_LANGS } from "../../src/web/src/voice.js";

test("voice: a reply is read in the language it is written in", () => {
  assert.equal(guessLang("Pronto. Você pagou 50 dólares ao fornecedor, não precisa fazer mais nada."), "pt");
  assert.equal(guessLang("Listo. Vos pagaste 50 dólares al proveedor, ¿querés algo más?"), "es");
  assert.equal(guessLang("Done. You paid the supplier and the receipt is ready, please check."), "en");
  assert.equal(guessLang("ok", "pt"), "pt");
  assert.equal(guessLang("12345", "es"), "es");
  assert.equal(guessLang("ação"), "pt");
  assert.equal(guessLang("año"), "es");
});

test("voice: language of the browser, and the right voice among the installed ones", () => {
  assert.equal(detectVoiceLang("pt-BR"), "pt"); assert.equal(detectVoiceLang("es-MX"), "es"); assert.equal(detectVoiceLang("de"), "en");
  const v = (lang: string, name: string) => ({ lang, name }) as SpeechSynthesisVoice;
  const voices = [v("en-US", "a"), v("pt_PT", "b"), v("pt-BR", "c"), v("es-ES", "d"), v("es-AR", "e")];
  assert.equal(pickVoice(voices, "pt")?.name, "c");
  assert.equal(pickVoice(voices, "es")?.name, "e");
  assert.equal(pickVoice([v("es-ES", "d")], "es")?.name, "d");
  assert.equal(pickVoice([v("pt_PT", "b")], "pt")?.name, "b");
  assert.equal(pickVoice([v("en-US", "a")], "pt"), undefined);
});

test("voice: links, addresses and markdown are not read out, and long text is cut", () => {
  assert.equal(speakable("Open https://moopay.cash/pay?c=BRL now **please**"), "Open now please");
  assert.equal(speakable("Sent to 0x2222222222222222222222222222222222222222 done"), "Sent to done");
  assert.equal(speakable("   "), "");
  assert.equal(speakable("a".repeat(2000)).length, 600);
});

test("voice: every language has all the control text and its own locale", () => {
  for (const l of VOICE_LANGS) {
    assert.ok(SPEECH_LOCALE[l].includes("-"));
    for (const [k, v] of Object.entries(VOICE_COPY[l])) assert.ok(v.length > 1, `${l}.${k}`);
  }
});
