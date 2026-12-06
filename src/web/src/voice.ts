/**
 * Voice for the chat, using the browser's own speech features (no key, nothing on our server).
 * Chrome and Safari may send the audio to the browser maker's speech service while someone is talking; the page says so before the first use.
 */
import { mountLangMenu, LANG_OPTIONS } from "./langmenu.js";
export { mountLangMenu, LANG_OPTIONS };
export type VoiceLang = "en" | "pt" | "es";
export const VOICE_LANGS: VoiceLang[] = ["en", "pt", "es"];
export const SPEECH_LOCALE: Record<VoiceLang, string> = { en: "en-US", pt: "pt-BR", es: "es-AR" };

export const detectVoiceLang = (nav: string = typeof navigator !== "undefined" ? navigator.language : "en"): VoiceLang => {
  const l = nav.toLowerCase();
  return l.startsWith("pt") ? "pt" : l.startsWith("es") ? "es" : "en";
};

const PT = ["você", "voce", "não", "nao", "uma", "para", "com", "obrigado", "obrigada", "pagamento", "pagar", "fornecedor", "quanto", "está", "sua", "seu", "olá", "oi", "reais"];
const ES = ["usted", "vos", "una", "para", "con", "los", "las", "gracias", "pago", "pagar", "proveedor", "cuánto", "cuanto", "está", "tu", "hola", "pesos", "qué", "que"];
const EN = ["the", "you", "your", "and", "is", "to", "for", "with", "please", "payment", "send", "how", "what", "thanks", "done"];

/** Which language a reply is written in, so it is read with the right voice. Falls back to the page language when it cannot tell. */
export function guessLang(text: string, fallback: VoiceLang = "en"): VoiceLang {
  const s = text.toLowerCase();
  const words = s.match(/[\p{L}]+/gu) ?? [];
  const score = (list: string[]) => words.filter((w) => list.includes(w)).length;
  let pt = score(PT), es = score(ES), en = score(EN);
  if (/[ãõç]/.test(s)) pt += 3;
  if (/[ñ¿¡]/.test(s)) es += 3;
  const best = Math.max(pt, es, en);
  if (best === 0) return fallback;
  const top = [pt === best, es === best, en === best].filter(Boolean).length;
  if (top > 1) return fallback;
  return pt === best ? "pt" : es === best ? "es" : "en";
}

/** What is worth reading aloud: no links, no markdown noise, no long ids. */
export function speakable(text: string): string {
  return text
    .replace(/https?:\/\/\S+/g, "")
    .replace(/0x[0-9a-fA-F]{8,}/g, "")
    .replace(/[`*_#>]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 600);
}

type SR = { lang: string; interimResults: boolean; continuous: boolean; start(): void; stop(): void; abort(): void; onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null; onend: (() => void) | null; onerror: ((e: { error: string }) => void) | null };
const win = (): (Window & { SpeechRecognition?: new () => SR; webkitSpeechRecognition?: new () => SR }) | undefined => (typeof window === "undefined" ? undefined : window);

export const canListen = (): boolean => { const w = win(); return !!w && !!(w.SpeechRecognition ?? w.webkitSpeechRecognition); };
export const canSpeak = (): boolean => typeof window !== "undefined" && "speechSynthesis" in window && typeof SpeechSynthesisUtterance !== "undefined";

export function pickVoice(voices: SpeechSynthesisVoice[], lang: VoiceLang): SpeechSynthesisVoice | undefined {
  const want = SPEECH_LOCALE[lang].toLowerCase();
  const prefix = lang;
  const norm = (v: SpeechSynthesisVoice) => v.lang.toLowerCase().replace("_", "-");
  return voices.find((v) => norm(v) === want) ?? voices.find((v) => norm(v).startsWith(prefix + "-")) ?? voices.find((v) => norm(v) === prefix);
}

let current: SpeechSynthesisUtterance | undefined;
export function stopSpeaking(): void { if (canSpeak()) { current = undefined; speechSynthesis.cancel(); } }

/** Reads text aloud, replacing anything already being read. Returns false when the browser cannot speak or there is nothing to say. */
export function speak(text: string, lang?: VoiceLang, fallback: VoiceLang = "en"): boolean {
  if (!canSpeak()) return false;
  const clean = speakable(text);
  if (!clean) return false;
  const l = lang ?? guessLang(clean, fallback);
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(clean);
  u.lang = SPEECH_LOCALE[l];
  const v = pickVoice(speechSynthesis.getVoices(), l);
  if (v) u.voice = v;
  u.rate = 1;
  current = u;
  u.onend = u.onerror = () => { if (current === u) current = undefined; };
  speechSynthesis.speak(u);
  return true;
}

export interface Listener { stop(): void }
/** One utterance at a time. onText gets the running transcript; final is true on the last call. */
export function listen(lang: VoiceLang, cb: { onText(text: string, final: boolean): void; onEnd(): void; onError(code: string): void }): Listener | null {
  const w = win();
  const Ctor = w?.SpeechRecognition ?? w?.webkitSpeechRecognition;
  if (!Ctor) return null;
  stopSpeaking(); // the microphone must not hear the reply
  const r = new Ctor();
  r.lang = SPEECH_LOCALE[lang];
  r.interimResults = true;
  r.continuous = false;
  r.onresult = (e) => {
    let text = "", final = false;
    for (let i = 0; i < e.results.length; i++) { const res = e.results[i]!; text += res[0]?.transcript ?? ""; if (res.isFinal) final = true; }
    cb.onText(text.trim(), final);
  };
  r.onerror = (e) => cb.onError(e.error);
  r.onend = () => cb.onEnd();
  try { r.start(); } catch { return null; }
  return { stop: () => { try { r.stop(); } catch { /* already stopped */ } } };
}

/** Short words for the controls, in each language. */
export const VOICE_COPY: Record<VoiceLang, { mic: string; listening: string; voiceOn: string; voiceOff: string; unsupported: string; denied: string; privacy: string; ok: string; cancel: string }> = {
  en: { mic: "Speak", listening: "Listening…", voiceOn: "Voice on", voiceOff: "Voice off", unsupported: "Your browser can't do voice here. Try Chrome or Safari.", denied: "Microphone access is blocked. Allow it in your browser settings.", privacy: "Voice uses your browser's speech service. Your browser may send what you say to its maker to turn it into text. MooPay never gets the audio. Turn voice on?", ok: "Turn on", cancel: "Not now" },
  pt: { mic: "Falar", listening: "Ouvindo…", voiceOn: "Voz ligada", voiceOff: "Voz desligada", unsupported: "Seu navegador não faz voz aqui. Tente o Chrome ou o Safari.", denied: "O acesso ao microfone está bloqueado. Libere nas configurações do navegador.", privacy: "A voz usa o serviço de fala do seu navegador. Ele pode enviar o que você diz ao fabricante para virar texto. A MooPay nunca recebe o áudio. Ligar a voz?", ok: "Ligar", cancel: "Agora não" },
  es: { mic: "Hablar", listening: "Escuchando…", voiceOn: "Voz activada", voiceOff: "Voz desactivada", unsupported: "Tu navegador no puede usar voz acá. Probá con Chrome o Safari.", denied: "El acceso al micrófono está bloqueado. Permitilo en la configuración del navegador.", privacy: "La voz usa el servicio de voz de tu navegador. Puede enviar lo que decís a su fabricante para pasarlo a texto. MooPay nunca recibe el audio. ¿Activar la voz?", ok: "Activar", cancel: "Ahora no" },
};

if (typeof window !== "undefined") (window as unknown as { MooVoice: unknown }).MooVoice = { mountLangMenu, LANG_OPTIONS, canListen, canSpeak, listen, speak, stopSpeaking, guessLang, detectVoiceLang, VOICE_COPY, SPEECH_LOCALE, VOICE_LANGS };
